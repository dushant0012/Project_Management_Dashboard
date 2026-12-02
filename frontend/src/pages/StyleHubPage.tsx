import { PanelTitle } from "../components/products/PanelTitle";
import { calendarDateFilters, FilterToolbar, TableControlsWorkspace } from "../components/custom-pages/Filters";
import type { TableToolbarControls } from "../components/table/TableControlsWorkspace";
import { ProductTableView } from "../components/table/ProductTableView";
import ColorableTable from "../components/table/ColorableTable";
import { PageOverlay } from "../components/ui/PageOverlay";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrdersToolbar as ListingToolbar, OrdersPageTitle as ListingPageTitle } from "../components/orders/OrdersToolbar";
import { StyleHubAssetGrid } from "../components/stylehub/StyleHubAssetGrid";
import { matchesExactStyleHubStyle, matchesStyleHubAsset } from "../lib/stylehubSearch";
import { matchesTableDateRange, type TableDateRange } from "../lib/tableDateRange";
import { EditableAssetFields } from "../components/stylehub/EditableAssetFields";
import { StyleHubMediaEditor } from "../components/stylehub/StyleHubMediaEditor";
import type { StyleHubCustomColumn } from "../lib/stylehubMetadataApi";
import { useAssetEdits } from "../components/stylehub/useAssetEdits";
import { effectiveAssetName, effectiveAssetType, type AssetField, type StyleHubAsset as Asset, type StyleHubStyle as Style } from "../lib/stylehubTypes";
import { SkBlock, SkCardGrid } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ProductTablePagination } from "../components/custom-pages/Filters";
import { createPortal } from "react-dom";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Crop,
  Download,
  ExternalLink,
  Film,
  HardDrive,
  ImagePlus,
  Images,
  Info,
  Layers,
  Link2,
  MoreVertical,
  Package,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Scissors,
  Send,
  Tag,
  Trash2,
  Upload,
  UserPlus,
  X,
} from "lucide-react";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import { StyleHubTagTopics } from "../components/StyleHubTagTopics";
import type { useAuth } from "../hooks/useAuth";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import { styleHubRequest, invalidateStyleHubCache, styleHubPermanentLink } from "../lib/stylehubApi";
import { api } from "../lib/api";
import { ColumnPill, type HeaderTone } from "../components/ColumnPill";
/* The app already has a confirm dialog that meets the standard — focus trap,
   Escape and scrim both meaning No, the SAFE answer holding focus, portalled
   out of the scrolling popup, rounded-md, semantic tokens. StyleHub had grown
   its own weaker copy: no focus trap, no Escape, not portalled, rounded-2xl.
   Two dialogs asking the same question should not be two pieces of code. */
import { ConfirmDialog } from "../components/customer-master/ConfirmDialog";
import { fileSha256, mayBeIdentical, pairWithStored, planUploads, type ReplaceChoice, type UploadPlan } from "../lib/stylehubReplace";
import type { User } from "../types";
import { StyleHubVideo, StyleHubVideoThumbnail } from "../components/StyleHubVideo";
import { StyleHubImage, preloadStyleHubImage, useStyleHubImageNeighbors } from "../components/StyleHubImage";
import { computeBoardLayout, repelOverlaps, type BoardLayoutMode } from "../components/panel/boardLayout";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { RESIZE_HANDLES, useResizableDialog } from "../components/customer-master/useResizableDialog";
import PanelHost from "../components/panel/PanelHost";
import { AttachedWidgetSlot, isWidgetDrag, useAttachedWidgets } from "../components/panel/AttachedWidgets";
import { usePanelLayout } from "../components/panel/usePanelLayout";
import { uid as panelUid, type PanelData, type WidgetDef, type WidgetInstance } from "../components/panel/types";
import type { PipelineItem } from "../components/designer/pipelineShared";

type AssetType = "image" | "video";
type AssetSource = "Shopify" | "Internal Upload" | "External Link";
type TaskStatus = "Not Started" | "Working on it" | "Done" | "Stuck" | "Open" | "Work in Progress" | "Completed";
type Priority = "Low" | "Normal" | "High" | "Urgent";
type ShopifyStatus = "Dashboard Only" | "Shopify Product";
type Store = "TDO" | "WDO" | "KOS" | "IM";

interface CatalogPage {
  items: Style[]; total: number; limit: number; offset: number;
  counts: { styles: number; assets: number; tagged: number; shopify: number };
}

interface Task {
  id: string;
  styleId: string;
  assetId: string;
  type: string;
  assignedTo: string;
  due: string;
  priority: Priority;
  instructions: string;
  output: string;
  status: TaskStatus;
  managerApproval?: string;
  styleNo?: string;
  imageUrl?: string;
}

export interface AssetNote {
  id: string;
  styleId: string;
  assetId: string; // "all" or specific assetId
  text: string;
  author: string;
  category?: string;
  createdAt: string;
}

const HIDDEN_STYLEHUB_VENDORS = new Set(["b_49efkfkl2d", "b_av43xzgdd9"]);
const isHiddenStyleHubVendor = (vendor?: string | null) => HIDDEN_STYLEHUB_VENDORS.has((vendor || "").trim().toLowerCase());
const visibleStyleHubVendor = (vendor?: string | null) => isHiddenStyleHubVendor(vendor) ? "Master Products" : (vendor || "").trim();
const STORAGE = {
  tasks: "stylehub-react-tasks-v1",
  assignees: "stylehub-react-assignees-v1",
  assetNotes: "stylehub-asset-notes-v1",
};
const ASSIGNEES = ["Priya", "Arjun", "Maya", "Rohan", "Neha"];
const uid = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function toStyleHubPanelData(styles: Style[], tasks: Task[], selectedStyleId?: string): PanelData {
  const scopedStyles = selectedStyleId ? styles.filter((style) => style.id === selectedStyleId) : styles;
  const styleById = new Map(scopedStyles.map((style) => [style.id, style]));
  const assetById = new Map(scopedStyles.flatMap(style => style.assets.map(asset => [asset.id, asset] as const)));
  const scopedIds = new Set(styleById.keys());
  const scopedTasks = tasks.filter((task) => scopedIds.has(task.styleId));
  const source = scopedTasks.length
    ? scopedTasks
    : scopedStyles.flatMap((style) => style.assets.map((asset) => ({
        id: asset.id, assetId: asset.id, type: effectiveAssetName(asset, style.styleNo), assignedTo: "", due: asset.date,
        priority: "Normal" as Priority, instructions: style.notes, output: "",
        status: "Open" as TaskStatus, styleId: style.id,
      })));
  const statusOrder = (status: string) => status === "Completed" || status === "Done" ? 3 : status === "Working on it" || status === "Work in Progress" ? 2 : 1;
  const items: PipelineItem[] = source.map((task, taskIndex) => {
    const style = styleById.get(task.styleId);
    const linkedAsset = assetById.get(task.assetId) || style?.assets[0];
    const stageOrder = statusOrder(task.status);
    return {
      id: taskIndex + 1,
      image_url: linkedAsset?.type === "image" ? (linkedAsset.thumbnailUrl || linkedAsset.url) : "",
      image_label: `${linkedAsset ? effectiveAssetName(linkedAsset, style?.styleNo) : style?.styleNo || "Style"} - ${task.type}`,
      current_stage_order: stageOrder,
      status: stageOrder === 3 ? "completed" : "in_progress",
      manual_status: task.status,
      priority: task.priority,
      due_date: task.due || null,
      assigned_user: task.assignedTo || null,
      note: task.instructions || style?.notes || null,
      created_at: linkedAsset?.date || new Date().toISOString(),
      content_type: linkedAsset?.type || null,
      style: style?.styleNo || null,
    };
  });
  return {
    items,
    stages: [
      { id: 1, name: "Open", stage_order: 1, stage_type: "working" },
      { id: 2, name: "In Progress", stage_order: 2, stage_type: "working" },
      { id: 3, name: "Completed", stage_order: 3, stage_type: "completed" },
    ],
    connectionKey: selectedStyleId ? `stylehub:${selectedStyleId}` : "stylehub",
  };
}

interface StorageUsage {
  usedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  percentUsed: number;
  assetCount: number;
}
interface ToastNotification { title: string; detail?: string; type?: "success" | "error" | "info" }
interface ConfirmDialogState { title: string; message: string; confirmLabel: string; cancelLabel?: string; feature: string; submitFeature: string; onConfirm: () => Promise<void> }
interface UploadProgressState { completed: number; total: number; fileName: string; status: "uploading" | "complete" | "error"; error?: string; progressText?: string; canPause?: boolean; paused?: boolean }
interface DropboxImportJob {
  status: "queued" | "running" | "pausing" | "paused" | "stopping" | "complete" | "failed";
  phase: "queued" | "downloading" | "uploading" | "complete" | "failed";
  downloadedBytes: number;
  downloadTotalBytes: number;
  completed: number;
  total: number;
  currentFile?: string;
  pauseRequested?: boolean;
  error?: string;
  result?: { folderName: string; styleCount: number; assetCount: number; stopped?: boolean };
}
interface UploadHistoryItem {
  id: string; sourceType: string; sourceUrl: string; sourceName: string; status: string;
  totalFiles: number; completedFiles: number; error: string; startedAt: string; finishedAt?: string | null;
}
interface ShopifySyncResult { productsMatched: number; urlsInserted: number; urlsUpdated: number; vendors: string[] }

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

interface BackendTag {
  id: number;
  name: string;
  usageCount: number;
}
const styleHubTagRequest = styleHubRequest;

const formatBytes = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
      : bytes >= 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${bytes} B`;
const isMediaFile = (file: File) =>
  file.type.startsWith("image/") ||
  file.type.startsWith("video/") ||
  /\.(avif|bmp|gif|heic|heif|jfif|jpe?g|png|svg|tiff?|webp|m4v|mkv|mov|mp4|mpeg|mpg|webm)$/i.test(
    file.name,
  );

/** Identifies a chosen file well enough to spot the same one picked twice. */
const fileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;

const folderNameFromSharedUrl = (rawUrl: string) => {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host !== "dropbox.com" && !host.endsWith(".dropbox.com")) return "";
    const parts = parsed.pathname
      .split("/")
      .filter(Boolean)
      .map((part) => decodeURIComponent(part).trim());
    const folderMarker = parts.findIndex((part) => part.toLowerCase() === "fo");
    const candidate = folderMarker >= 0 && parts.length > folderMarker + 3 ? parts.at(-1) : "";
    if (!candidate || ["s", "sh", "scl", "fo", "home"].includes(candidate.toLowerCase())) return "";
    return candidate.replace(/[\\/:*?"<>|]+/g, "-").trim();
  } catch {
    return "";
  }
};
const isDropboxFolderUrl = (rawUrl: string) => {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.hostname.toLowerCase().endsWith("dropbox.com") && parsed.pathname.includes("/fo/");
  } catch { return false; }
};

const field = "input-field h-10 w-full text-sm";
const formatStyleHubDate = (value?: string | null) => {
  if (!value) return "�";
  const parsed = new Date(`${value.slice(0, 10)}T00:00:00`);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" });
};const label = "mb-1.5 block text-xs font-semibold text-dark-text2";
/* Column headers as spatial pills, matching W List: tinted per column and
   raised (inset ring + shadow) so they read as labels above the sheet. */
const modalBox =
  "w-full max-w-2xl overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl";

function StatusBadge({ status }: { status: TaskStatus | ShopifyStatus }) {
  const cls =
    status === "Completed"
      ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      : status === "Work in Progress"
        ? "border-indigo-500/20 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
        : status === "Not Started"
          ? "border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300"
          : "border-slate-500/20 bg-slate-500/10 text-slate-600 dark:text-dark-text2";
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium ${cls}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />
      {status}
    </span>
  );
}

function Modal({
  title,
  onClose,
  children,
  wide = false,
  fill = false,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
  /** Fixed height with a scrolling body, so content that appears later (an
   *  upload review) never resizes the dialog under the pointer. */
  fill?: boolean;
}) {
  return (
    <PageOverlay><div
      className="theme-overlay fixed inset-0 z-[10000] flex items-center justify-center p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={`${modalBox} ${wide ? "max-w-5xl" : "max-w-2xl"} ${fill ? "flex h-[min(90vh,880px)] flex-col" : ""}`}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-dark-border px-6 py-4">
          <h2 className="text-base font-semibold text-dark-text">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="cursor-pointer rounded-md p-2 text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
          >
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div></PageOverlay>
  );
}

/* ── Upload progress ───────────────────────────────────────────────────────
 * One dialog for four states: uploading, paused, complete, stopped. The state
 * is named by a coloured pill rather than left for the reader to infer from an
 * icon colour, and the tone drives the icon, the pill and the bar together so
 * they can never disagree.
 *
 * Numbers are monospace and tabular so the count and the percentage stop
 * jittering as they tick up — at 2/4 -> 3/4 the old proportional digits shifted
 * the whole row sideways on every file.
 */
function UploadProgressDialog({ progress, onClose, onPause, onStop, onMinimize }: { progress: UploadProgressState; onClose: () => void; onPause?: () => void; onStop?: () => void; onMinimize?: () => void }) {
  const percent = progress.total ? Math.min(100, Math.round((progress.completed / progress.total) * 100)) : 0;
  const settled = progress.status !== "uploading";

  const state =
    progress.status === "error"
      ? { tone: "rose" as HeaderTone, label: "Stopped", title: "Upload stopped", bar: "bg-rose-500", icon: "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400" }
      : progress.status === "complete"
        ? { tone: "emerald" as HeaderTone, label: "Complete", title: "Upload complete", bar: "bg-emerald-500", icon: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" }
        : progress.paused
          ? { tone: "amber" as HeaderTone, label: "Paused", title: "Upload paused", bar: "bg-amber-500", icon: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400" }
          : { tone: "indigo" as HeaderTone, label: "Uploading", title: "Importing Dropbox assets", bar: "bg-indigo-600 dark:bg-indigo-500", icon: "border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400" };

  return (
    <PageOverlay><div className="theme-overlay fixed inset-0 z-[12500] flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-progress-title"
        className="tdo-dialog-panel w-full max-w-[400px] overflow-hidden rounded-md border border-dark-border2/70 bg-dark-bg2 shadow-[0_24px_60px_-16px_rgba(15,23,42,0.45)] dark:shadow-[0_24px_60px_-16px_rgba(0,0,0,0.75)]"
      >
        <div className="flex items-start gap-3 px-5 pt-5">
          <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-md border shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] ${state.icon}`}>
            <Upload size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="upload-progress-title" className="text-[15px] font-bold leading-snug text-dark-text">{state.title}</h2>
              <ColumnPill label={state.label} tone={state.tone} />
            </div>
            <p className={`mt-1 text-[12px] leading-relaxed text-dark-text3 ${progress.status === "error" ? "break-words" : "truncate"}`} title={progress.error || progress.fileName}>
              {progress.error || progress.fileName}
            </p>
          </div>
          {progress.status === "uploading" && onMinimize && (
            <button
              type="button"
              onClick={onMinimize}
              className="shrink-0 cursor-pointer rounded-md border border-dark-border px-2.5 py-1 text-[11px] font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
            >
              Minimize
            </button>
          )}
        </div>

        <div className="px-5 pb-5 pt-4">
          <div
            className="h-1.5 overflow-hidden rounded-full bg-dark-bg3"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={state.title}
          >
            <div className={`h-full rounded-full transition-[width] duration-300 ${state.bar}`} style={{ width: `${percent}%` }} />
          </div>
          <div className="mt-2.5 flex items-baseline justify-between gap-3">
            <span className="truncate font-mono text-[11px] tabular-nums text-dark-text2">
              {progress.progressText || `${progress.completed} of ${progress.total} completed`}
            </span>
            <span className="shrink-0 font-mono text-[13px] font-bold tabular-nums text-dark-text">{percent}%</span>
          </div>

          {progress.status === "uploading" && progress.canPause && onPause && (
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              {progress.paused && onStop && (
                <button
                  type="button"
                  onClick={onStop}
                  className="inline-flex h-9 cursor-pointer items-center justify-center rounded-md border border-rose-500/40 bg-rose-500/10 px-4 text-[12px] font-bold text-rose-700 transition-colors duration-150 hover:bg-rose-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:text-rose-300"
                >
                  Stop &amp; keep uploaded
                </button>
              )}
              <button
                type="button"
                onClick={onPause}
                className="inline-flex h-9 cursor-pointer items-center justify-center rounded-md border border-dark-border bg-dark-bg2 px-4 text-[12px] font-bold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                {progress.paused ? "Resume upload" : "Pause upload"}
              </button>
            </div>
          )}

          {settled && (
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                autoFocus
                onClick={onClose}
                className="inline-flex h-9 cursor-pointer items-center justify-center rounded-md bg-indigo-600 px-5 text-[12px] font-bold text-white transition-colors duration-150 hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div></PageOverlay>
  );
}

function Media({
  asset,
  className = "",
  onClick,
}: {
  asset: Asset;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`group relative isolate block shrink-0 overflow-hidden bg-dark-bg3 [contain:layout_paint] ${className}`}
      title={effectiveAssetName(asset)}
    >
      {asset.type === "image" ? (
        <img
          src={asset.thumbnailUrl || asset.url}
          alt={effectiveAssetName(asset)}
          loading="lazy"
          decoding="async"
          className="block h-full w-full object-cover"
        />
      ) : (
        <StyleHubVideoThumbnail
          src={asset.url}
          alt={effectiveAssetName(asset)}
          className="block h-full w-full object-cover"
        />
      )}
    </button>
  );
}

export default function StyleHubPage({ auth }: { auth: ReturnType<typeof useAuth> }) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "stylehub");
  const canFeature = useCallback((name: string) => {
    if (!canUseDashboardFeature(dashboard, `can_feature_sh_${name}`, auth.user?.role, auth.sections?.stylehub, dashboards)) return false;
    if (name === "assign_submit" && !["drive", "task_tracker", "task_management"].some(section => auth.canView(section) && auth.canEdit(section))) return false;
    const visited = new Set<string>();
    let key: string | null | undefined = `can_feature_sh_${name}`;
    while (key) {
      if (visited.has(key) || !isDashboardTabOn(dashboards, "stylehub", key.replace(/^can_feature_sh_/, ""))) return false;
      visited.add(key);
      const feature = dashboard?.features?.find(item => item.key === key);
      if (!feature) return false;
      key = feature.parent_key;
    }
    return true;
  }, [dashboard, dashboards, auth.user?.role, auth.sections?.stylehub, auth.canView, auth.canEdit]);
  const featureAccessRef = useRef(canFeature);
  featureAccessRef.current = canFeature;
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const canNow = (name: string) => mountedRef.current && featureAccessRef.current(name);
  const requireFeature = (name: string) => { if (!canNow(name)) throw new Error("This StyleHub action is no longer permitted."); };
  const canStyles = canFeature("styles");
  const canHistory = canFeature("history");
  const canTools = canFeature("tools");
  const canArrange = canFeature("arrange");
  /* Open wide, like W List and SOP: fold the department rail once on arrival.
     Deferred a frame because Layout (the parent) attaches its listener after
     this child effect runs; reopening the rail afterwards sticks. */
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("collapseSidebar")));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const [storedStyles, setStyles] = useState<Style[]>([]);
  const styles = canStyles ? storedStyles : [];
  const [catalog, setCatalog] = useState<CatalogPage | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Partial<Record<"styles" | "history", number>>>({});
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [catalogError, setCatalogError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [browseOffset, setBrowseOffset] = useState(0);
  const [browseTotal, setBrowseTotal] = useState<number | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [tasks, setTasks] = useState<Task[]>(() =>
    readStored(STORAGE.tasks, []),
  );
  const [storageUsage, setStorageUsage] = useState<StorageUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [savedTags, setSavedTags] = useState<BackendTag[]>([]);
  const [savedTagsReady, setSavedTagsReady] = useState(false);
  const [assignees, setAssignees] = useState<string[]>(() =>
    readStored(STORAGE.assignees, []),
  );
  const [requestedTab, setTab] = useState<"styles" | "history">("styles");
  const availableTabs = (["styles", "history"] as const).filter(key => key === "styles" ? canStyles : canHistory);
  const tab = availableTabs.includes(requestedTab) ? requestedTab : availableTabs[0];
  const inPanel = useWorkspaceSubtabs(availableTabs.map(key => ({ key, label: key === "styles" ? "Styles" : "Upload History" })), tab, key => setTab(key as never));
  useEffect(() => { if (tab && tab !== requestedTab) setTab(tab); }, [tab, requestedTab]);
  const [query, setQuery] = useState("");
  const [store, setStore] = useState("All Stores");
  const [source, setSource] = useState("All Sources");
  const [taskStatus, setTaskStatus] = useState("All Task Status");
  const [shopify, setShopify] = useState("All");
  const [viewer, setViewer] = useState<{
    styleId: string;
    assetId: string;
  } | null>(null);
  const [tableMediaPreview, setTableMediaPreview] = useState<{ asset: Asset; x: number; y: number } | null>(null);
  const [tableMediaLightbox, setTableMediaLightbox] = useState<{
    asset: Asset;
    mediaUrl: string | null;
  } | null>(null);
  const [tableMediaVideoReady, setTableMediaVideoReady] = useState<string | null>(null);
  const [tableMediaIsLandscape, setTableMediaIsLandscape] = useState(false);
  const tableMediaLightboxRequestRef = useRef(0);
  const closeTableMediaLightbox = () => {
    tableMediaLightboxRequestRef.current += 1;
    setTableMediaVideoReady(null);
    setTableMediaIsLandscape(false);
    setTableMediaLightbox(null);
  };
  const openTableMediaLightbox = async (asset: Asset) => {
    if (!canNow("viewer")) return;
    const requestId = ++tableMediaLightboxRequestRef.current;
    setTableMediaPreview(null);
    setTableMediaVideoReady(null);
    setTableMediaIsLandscape(false);
    // Keep the thumbnail at its natural aspect and size until the renewed video
    // URL has enough metadata to size the real player without a layout jump.
    setTableMediaLightbox({
      asset,
      mediaUrl: asset.type === "image" ? asset.thumbnailUrl || asset.url : asset.url,
    });
    try {
      const fresh = await styleHubRequest<{ url: string }>(`/assets/${encodeURIComponent(asset.id)}/preview`, { cacheMs: 0 });
      if (requestId !== tableMediaLightboxRequestRef.current || !canNow("viewer")) return;
      setTableMediaLightbox(current => current?.asset.id === asset.id ? { ...current, mediaUrl: fresh.url } : current);
    } catch (error) {
      if (requestId === tableMediaLightboxRequestRef.current) {
        setToast(error instanceof Error ? error.message : "Unable to load the full-size preview");
      }
    }
  };
  const patchAsset = useCallback((id: string, patch: (asset: Asset) => Asset) => {
    setStyles(all => all.map(style => ({ ...style, assets: style.assets.map(asset => asset.id === id ? patch(asset) : asset) })));
    setTableMediaPreview(current => current?.asset.id === id ? { ...current, asset: patch(current.asset) } : current);
    setTableMediaLightbox(current => current?.asset.id === id ? { ...current, asset: patch(current.asset) } : current);
  }, []);
  const assetEdits = useAssetEdits(patchAsset, requireFeature);
  const assetEditsRef = useRef(assetEdits);
  assetEditsRef.current = assetEdits;

  const [createOpen, setCreateOpen] = useState(false);
  const [editStyle, setEditStyle] = useState<Style | null>(null);
  const [mediaStyle, setMediaStyle] = useState<Style | null>(null);
  const [taskTarget, setTaskTarget] = useState<{
    styleId: string;
    assetId?: string;
  } | null>(null);
  const [toast, setToast] = useState<string | ToastNotification | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  /* Rows picked for deletion, keyed the same way the row itself is
     (`styleId:assetId`). A Set because the only questions ever asked are "is
     this row in it" and "how many", and both are O(1). */
  const [selectedRows, setSelectedRows] = useState<Set<string>>(new Set());
  const [bulkPushOpen, setBulkPushOpen] = useState(false);
  const [bulkPushTab, setBulkPushTab] = useState<"tags">("tags");
  const [bulkAddTagDraft, setBulkAddTagDraft] = useState("");
  const [bulkRemoveTagDraft, setBulkRemoveTagDraft] = useState("");
  const [bulkSelectedTags, setBulkSelectedTags] = useState<string[]>([]);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [dropboxImportJobId, setDropboxImportJobId] = useState("");
  const [uploadProgressMinimized, setUploadProgressMinimized] = useState(false);
  const [createdAtSort, setCreatedAtSort] = useState<"asc" | "desc">("desc");
  const [uploadHistory, setUploadHistory] = useState<UploadHistoryItem[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyVersion, setHistoryVersion] = useState(0);
  const [stylePage, setStylePage] = useState(1);
  const [assetDateRange, setAssetDateRange] = useState<TableDateRange>({ start: "", end: "" });
  const [uploadDateRange, setUploadDateRange] = useState<TableDateRange>({ start: "", end: "" });
  const [shopifySyncOpen, setShopifySyncOpen] = useState(false);
  const [canvaWorkflowOpen, setCanvaWorkflowOpen] = useState(false);
  const { layout: panelLayout, setLayout: setPanelLayout, saving: panelSaving } = usePanelLayout("stylehub.panel", canArrange, canTools);
  const [draggedLibId, setDraggedLibId] = useState<string | null>(null);
  const uploadOriginRef = useRef<"create_asset" | "add_media">("create_asset");
  useEffect(() => {
    if (!canStyles) { setStyles([]); setCatalog(null); setSelectedRows(new Set()); setLoading(false); }
    if (!canHistory) { setUploadHistory([]); setHistoryLoaded(false); }
    if (!canFeature("viewer")) setViewer(null);
    if (!canFeature("create_asset")) setCreateOpen(false);
    if (!canFeature("edit_style")) setEditStyle(null);
    if (!canFeature("add_media")) setMediaStyle(null);
    if (!canFeature("assign_task")) setTaskTarget(null);
    if (!canFeature("sync_shopify")) setShopifySyncOpen(false);
    if (!canFeature("canva")) { setCanvaWorkflowOpen(false); }
    if (!canFeature("delete")) setSelectedRows(new Set());
    if (confirmDialog && !canFeature(confirmDialog.feature)) setConfirmDialog(null);
    if (!canFeature("upload_progress")) setUploadProgressMinimized(true);
    if (!canFeature("upload_media") || !canFeature(uploadOriginRef.current)) {
      setUploadProgress(null); setDropboxImportJobId(""); setUploadProgressMinimized(false);
    }
  }, [canFeature, canStyles, canHistory, confirmDialog]);
  const panelData = useMemo(() => toStyleHubPanelData(panelLayout.open || viewer ? styles : [], tasks, viewer?.styleId), [styles, tasks, viewer?.styleId, panelLayout.open]);
  const addPanelWidget = useCallback(
    (def: WidgetDef, atIndex?: number, settings?: WidgetInstance["settings"], title?: string) => {
      if (!featureAccessRef.current("arrange")) return;
      const instance: WidgetInstance = { uid: panelUid(), id: def.id, settings: { ...def.defaults, ...settings }, title };
      setPanelLayout((current) => {
        const existing = current.items.findIndex((widget) => widget.id === def.id);
        if (existing !== -1) {
          if (typeof atIndex !== "number") return { ...current, open: true };
          const items = [...current.items];
          const [moved] = items.splice(existing, 1);
          items.splice(Math.max(0, Math.min(atIndex > existing ? atIndex - 1 : atIndex, items.length)), 0, moved);
          return { ...current, open: true, items };
        }
        const items = [...current.items];
        items.splice(typeof atIndex === "number" ? Math.max(0, Math.min(atIndex, items.length)) : items.length, 0, instance);
        return { ...current, open: true, items };
      });
    },
    [setPanelLayout],
  );

  useEffect(() => {
    localStorage.setItem(STORAGE.tasks, JSON.stringify(tasks));
  }, [tasks]);
  useEffect(() => {
    localStorage.setItem(STORAGE.assignees, JSON.stringify(assignees));
  }, [assignees]);
  const mergeStyles = useCallback((items: Style[]) => {
    if (!mountedRef.current || !featureAccessRef.current("styles")) return;
    setStyles(previous => {
      const byId = new Map(previous.map(style => [style.id, style]));
      items.forEach(style => byId.set(style.id, { ...style, assets: style.assets.map(asset => assetEditsRef.current.mergeAsset(asset)) }));
      return [...byId.values()];
    });
  }, []);
  const reloadCatalog = useCallback(() => {
    invalidateStyleHubCache();
    setCatalogVersion(version => version + 1);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { setSearchQuery(query.trim()); setStylePage(1); }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => { setStylePage(1); }, [store, source, taskStatus, shopify, createdAtSort]);
  const localTaskStyleIds = useMemo(() => [...new Set(tasks.filter(task => !task.id.startsWith("pipe-") && task.status === taskStatus).map(task => task.styleId).filter(id => /^\d+$/.test(id)))].join(","), [tasks, taskStatus]);
  const catalogPath = useMemo(() => {
    const params = new URLSearchParams({ limit: "50", offset: String((stylePage - 1) * 50), query: searchQuery, exact_style: "true" });
    if (store !== "All Stores") params.set("store", store);
    if (source !== "All Sources") params.set("source", source);
    if (shopify !== "All") params.set("shopify_status", shopify);
    if (assetDateRange.start) params.set("date_from", assetDateRange.start);
    if (assetDateRange.end) params.set("date_to", assetDateRange.end);
    params.set("sort_order", createdAtSort);
    if (taskStatus !== "All Task Status") {
      params.set("task_status", taskStatus);
      if (localTaskStyleIds) params.set("local_task_style_ids", localTaskStyleIds);
    }
    return "/catalog?" + params.toString();
  }, [stylePage, searchQuery, store, source, shopify, taskStatus, localTaskStyleIds, createdAtSort, assetDateRange]);
  useEffect(() => {
    if (tab !== "styles") { setLoading(false); return; }
    let active = true;
    setLoading(true);
    setCatalogError("");
    void styleHubRequest<CatalogPage>(catalogPath).then(page => {
      if (!active) return;
      setCatalog(page);
      setLastUpdated(previous => ({ ...previous, styles: Date.now() }));
      mergeStyles(page.items);
      const lastPage = Math.max(1, Math.ceil(page.total / 50));
      if (stylePage > lastPage) setStylePage(lastPage);
    }).catch(error => {
      if (active) setCatalogError(error instanceof Error ? error.message : "Unable to load styles");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [catalogPath, catalogVersion, tab, mergeStyles, stylePage]);
  // Supporting data never gates the catalog. Tag names start loading with the
  // page so the Create Asset field is already filled when it opens, and a
  // picker that opens first does not wait on that delay.
  useEffect(() => {
    if (!canStyles) return;
    let active = true;
    const pickerOpen = Boolean(viewer || taskTarget || mediaStyle || createOpen || editStyle);
    const loadTags = () => {
      void styleHubRequest<BackendTag[]>("/tags?limit=100").then(data => {
        if (!active) return;
        setSavedTags(data);
        setSavedTagsReady(true);
      }).catch(error => {
        if (!active) return;
        setSavedTagsReady(true);
        if (pickerOpen) setToast(error.message);
      });
    };
    const timer = pickerOpen ? 0 : window.setTimeout(loadTags, 200);
    if (pickerOpen) {
      if (!savedTags.length) setSavedTagsReady(false);
      loadTags();
    }
    if (taskTarget && canFeature("assign_task")) void styleHubRequest<Array<{ id: number; name: string }>>("/assignees").then(data => { if (active && featureAccessRef.current("assign_task")) setAssignees(data.map(user => user.name)); }).catch(error => { if (active) setToast(error.message); });
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [Boolean(viewer), Boolean(taskTarget), Boolean(mediaStyle), createOpen, Boolean(editStyle), canFeature, canStyles]);
  const canReadPipeline = canStyles && (auth.canView("drive") || auth.canView("task_tracker"));
  useEffect(() => {
    if (!canReadPipeline) return;
    let active = true;
    void styleHubRequest<Array<{ id: number; style?: string; image_label?: string; image_url?: string; assigned_user?: string; priority?: string; manual_status?: string; due_date?: string; note?: string; output?: string; approval_status?: string }>>("/api/v1/designer/pipeline/items?connectionKey=DEFAULT&summary=true&stylehub_only=true").then(items => {
      if (!active) return;
      setTasks(previous => {
        const oldById = new Map(previous.map(task => [task.id, task]));
        const backendTasks: Task[] = items.filter(item => item.style).map(item => ({
          id: "pipe-" + item.id, styleId: oldById.get("pipe-" + item.id)?.styleId || "", assetId: oldById.get("pipe-" + item.id)?.assetId || "",
          styleNo: item.style, imageUrl: item.image_url, type: item.image_label || "Designer Work",
          assignedTo: item.assigned_user || "Unassigned", due: item.due_date || "", priority: (item.priority as Priority) || "Normal",
          instructions: item.note || "", output: item.output || "", status: (item.manual_status as TaskStatus) || "Not Started", managerApproval: item.approval_status || "Pending Review",
        }));
        return [...previous.filter(task => !task.id.startsWith("pipe-")), ...backendTasks];
      });
    }).catch(error => { if (active) setToast(error.message); });
    return () => { active = false; };
  }, [canReadPipeline]);
  useEffect(() => {
    if (!styles.length) return;
    const byNumber = new Map(styles.map(style => [style.styleNo.toLowerCase(), style]));
    setTasks(previous => {
      let changed = false;
      const next = previous.map(task => {
        const style = task.styleNo ? byNumber.get(task.styleNo.toLowerCase()) : undefined;
        if (!style) return task;
        const asset = style.assets.find(asset => asset.id === task.assetId || asset.url.split("?")[0] === task.imageUrl?.split("?")[0]) || style.assets[0];
        if (task.styleId === style.id && task.assetId === (asset?.id || "")) return task;
        changed = true;
        return { ...task, styleId: style.id, assetId: asset?.id || "" };
      });
      return changed ? next : previous;
    });
  }, [styles, tasks]);
  useEffect(() => {
    if (!canStyles) { setStorageUsage(null); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      void styleHubRequest<StorageUsage>("/storage").then(usage => { if (active) setStorageUsage(usage); }).catch(() => undefined);
    }, 1000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [canStyles]);
  const loadMoreStyles = async () => {
    if (browsing || !canNow("styles")) return;
    setBrowsing(true);
    try {
      const page = await styleHubRequest<CatalogPage>("/catalog?limit=50&offset=" + browseOffset);
      if (!canNow("styles")) return;
      mergeStyles(page.items);
      setBrowseOffset(browseOffset + page.items.length);
      setBrowseTotal(page.total);
    } catch (error) { setToast(error instanceof Error ? error.message : "Unable to load styles"); }
    finally { setBrowsing(false); }
  };
  useEffect(() => {
    if (tab !== "history") return;
    let active = true;
    const loadHistory = () => {
      if (!active || !featureAccessRef.current("history")) return;
      setHistoryLoading(true);
      const params = new URLSearchParams();
      if (uploadDateRange.start) params.set("date_from", uploadDateRange.start);
      if (uploadDateRange.end) params.set("date_to", uploadDateRange.end);
      void styleHubRequest<UploadHistoryItem[]>(params.size ? `/upload-history?${params}` : "/upload-history").then(items => {
        if (!active || !featureAccessRef.current("history")) return;
        setUploadHistory(items);
        setLastUpdated(previous => ({ ...previous, history: Date.now() }));
        setHistoryLoaded(true);
        setHistoryError("");
      }).catch(error => {
        if (active) setHistoryError(error instanceof Error ? error.message : "Unable to load upload history");
        if (active) setToast(error instanceof Error ? error.message : "Unable to load upload history");
      }).finally(() => { if (active) setHistoryLoading(false); });
    };
    loadHistory();
    return () => { active = false; };
  }, [tab, historyVersion, uploadDateRange]);
  useEffect(() => {
    const refresh = () => {
      if (!featureAccessRef.current("styles")) return;
      void styleHubTagRequest<BackendTag[]>("/tags?limit=100")
        .then(tags => { if (mountedRef.current && featureAccessRef.current("styles")) { setSavedTags(tags); setSavedTagsReady(true); } })
        .catch(() => undefined);
    };
    window.addEventListener("stylehubTagsChanged", refresh);
    return () => window.removeEventListener("stylehubTagsChanged", refresh);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const duration = typeof toast === "object" && toast ? 5000 : 2600;
    const timer = window.setTimeout(() => setToast(null), duration);
    return () => clearTimeout(timer);
  }, [toast]);

  const q = searchQuery.toLowerCase();
  const tasksByStyle = useMemo(() => {
    const result = new Map<string, Task[]>();
    for (const task of tasks) {
      const group = result.get(task.styleId) || [];
      group.push(task);
      result.set(task.styleId, group);
    }
    return result;
  }, [tasks]);
  const styleTasks = (id: string) => tasksByStyle.get(id) || [];
  const styleById = useMemo(() => new Map(styles.map(style => [style.id, style])), [styles]);
  const visibleStyles = useMemo(() => {
    if (!canStyles) return [];
    const styles = (catalog?.items || []).map(style => styleById.get(style.id) || style).filter(style => matchesExactStyleHubStyle(style, q));
    if (!assetDateRange.start && !assetDateRange.end) return styles;
    return styles.flatMap(style => {
      const assets = style.assets.filter(asset => matchesTableDateRange(asset.date, assetDateRange));
      return assets.length ? [{ ...style, assets }] : [];
    });
  }, [catalog, styleById, canStyles, q, assetDateRange]);
  const selectedAssetTargets = useMemo(() => visibleStyles.flatMap(style => style.assets.map(asset => ({ style, asset, rowKey: `${style.id}:${asset.id}` }))).filter(target => selectedRows.has(target.rowKey)), [visibleStyles, selectedRows]);
  const filtered = visibleStyles;
  const matchingAssets = useMemo(() => !q ? [] : visibleStyles.flatMap(style => style.assets
    .map(asset => ({ style, asset }))), [visibleStyles, q]);
  const stylesPerPage = 50;
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportHeight, setViewportHeight] = useState<number>();
  useEffect(() => {
    const measure = () => {
      if (viewportRef.current) setViewportHeight(Math.max(180, window.innerHeight - viewportRef.current.getBoundingClientRect().top - 16));
    };
    const frame = requestAnimationFrame(measure);
    // Header controls can wrap without a window resize (sidebar/tool panel changes).
    const workspace = viewportRef.current?.closest("[data-workspace-content]")?.parentElement;
    const header = workspace?.querySelector("header");
    const observer = new ResizeObserver(measure);
    if (header) observer.observe(header);
    if (workspace) observer.observe(workspace);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.removeEventListener("resize", measure); window.visualViewport?.removeEventListener("resize", measure); };
  }, [inPanel, tab]);
  const filteredTotal = catalog?.total || 0;
  const stylePageCount = Math.max(1, Math.ceil(filteredTotal / stylesPerPage));

  const refreshStorage = () => {
    if (!canNow("styles")) return;
    reloadCatalog();
    void styleHubRequest<StorageUsage>("/storage", { cacheMs: 0 }).then(value => { if (canNow("styles")) setStorageUsage(value); }).catch(() => undefined);
  };
  const mediaEdited = (styleId: string, saved: Asset) => {
    setStyles((all) => all.map((style) => style.id === styleId
      ? { ...style, assets: style.assets.map((asset) => asset.id === saved.id ? saved : asset) }
      : style));
    refreshStorage();
  };
  const updateStyle = async (next: Style) => {
    requireFeature("save_style");
    const saved = await styleHubRequest<Style>(`/styles/${next.id}`, {
      method: "PUT",
      body: JSON.stringify(next),
    });
    if (!canNow("styles")) return;
    setStyles((all) => all.map((s) => (s.id === next.id ? saved : s)));
    reloadCatalog();
    setToast("Style updated");
  };
  const updateAssetField = async (styleId: string, asset: Asset, field: AssetField, value: string) => {
    const styleNumber = styles.find(style => style.id === styleId)?.styleNo || "";
    await assetEdits.save(asset, field, value, styleNumber);
    if (canNow("styles")) setToast("Asset updated");
  };
  const updateAssetVendor = (styleId: string, asset: Asset, vendor: string) => updateAssetField(styleId, asset, "vendor", vendor);
  /* Deletes the WHOLE style and every file under it. The catalogue now shows
     one row per image, so this must never be reachable from a row that
     represents a single file — use deleteAsset for that. The count is spelled
     out because the server hard-deletes from both the database and R2; there is
     no archive to restore from. */
  const deleteRow = async (id: string) => {
    if (!canNow("delete")) return;
    const style = styles.find((item) => item.id === id);
    const fileCount = style?.assets.length ?? 0;
    setConfirmDialog({ feature: "delete", submitFeature: "delete_assets", title: "Delete the whole style?", message: `Delete style ${style?.styleNo || "this row"}${fileCount ? ` and all ${fileCount} of its file${fileCount === 1 ? "" : "s"}` : ""} from StyleHub and R2? This cannot be undone.`, confirmLabel: "Delete style", onConfirm: async () => { requireFeature("delete_assets"); await styleHubRequest<void>(`/styles/${id}`, { method: "DELETE" }); setStyles(all => all.filter(s => s.id !== id)); setTasks(all => all.filter(t => t.styleId !== id)); refreshStorage(); setToast("Style deleted"); } });
  };
  const syncAll = () => { if (canNow("sync_shopify")) setShopifySyncOpen(true); };
  const openAsset = (styleId: string, assetId: string) => { if (canNow("viewer")) setViewer({ styleId, assetId }); };
  const openTaskAsset = async (task: Task) => {
    try {
      let style = styles.find(item => item.id === task.styleId || (task.styleNo && item.styleNo.toLowerCase() === task.styleNo.toLowerCase()));
      if (!style && task.styleId) style = await styleHubRequest<Style>("/styles/" + task.styleId);
      if (!style && task.styleNo) {
        const page = await styleHubRequest<CatalogPage>("/catalog?limit=100&query=" + encodeURIComponent(task.styleNo));
        style = page.items.find(item => item.styleNo.toLowerCase() === task.styleNo!.toLowerCase());
      }
      if (!style) throw new Error("The style for this task is no longer available");
      mergeStyles([style]);
      const asset = style.assets.find(item => item.id === task.assetId || item.url.split("?")[0] === task.imageUrl?.split("?")[0]) || style.assets[0];
      if (!asset) throw new Error("This style has no media");
      openAsset(style.id, asset.id);
    } catch (error) { setToast(error instanceof Error ? error.message : "Unable to open task"); }
  };
  const downloadAsset = async (asset: Asset) => {
    if (!canNow("download")) return;
    try {
      const result = await styleHubRequest<{ url: string }>(
        `/assets/${encodeURIComponent(asset.id)}/download`,
      );
      if (!canNow("download")) return;
      const link = document.createElement("a");
      link.href = result.url;
      link.download = asset.fileName;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      setToast(
        error instanceof Error ? error.message : "Unable to download asset",
      );
    }
  };
  const deleteAsset = async (asset: Asset) => {
    if (!canNow("delete")) return;
    setConfirmDialog({ feature: "delete", submitFeature: "delete_assets", title: "Delete this asset?", message: `Delete ${effectiveAssetName(asset)} from StyleHub and R2? This cannot be undone.`, confirmLabel: "Delete asset", onConfirm: async () => { requireFeature("delete_assets"); await styleHubRequest<void>(`/assets/${encodeURIComponent(asset.id)}`, { method: "DELETE" }); setStyles(all => all.map(style => ({ ...style, assets: style.assets.filter(item => item.id !== asset.id) }))); setViewer(null); refreshStorage(); setToast("Asset deleted"); } });
  };
  /* Bulk delete. Each row is one asset, so the normal case is a list of assets;
     a row for a style that has no media at all can only mean the style itself,
     so it falls back to removing the style. Deletions run one at a time rather
     than through Promise.all — the server hard-deletes from R2 and the database,
     and a burst of parallel deletes is exactly where a partial failure becomes
     impossible to reason about. Whatever DID delete is reflected either way. */
  const deleteSelectedRows = async () => {
    requireFeature("delete_assets");
    const targets = visibleStyles.flatMap(style => {
      const rows = style.assets.length ? style.assets : [null];
      return rows
        .filter(asset => selectedRows.has(asset ? `${style.id}:${asset.id}` : `${style.id}:empty`))
        .map(asset => ({ style, asset }));
    });
    const removedAssets = new Set<string>();
    const removedStyles = new Set<string>();
    try {
      for (const { style, asset } of targets) {
        requireFeature("delete_assets");
        if (asset) {
          await styleHubRequest<void>(`/assets/${encodeURIComponent(asset.id)}`, { method: "DELETE" });
          removedAssets.add(asset.id);
        } else {
          await styleHubRequest<void>(`/styles/${style.id}`, { method: "DELETE" });
          removedStyles.add(style.id);
        }
      }
    } finally {
      if (removedAssets.size || removedStyles.size) {
        setStyles(all => all
          .filter(style => !removedStyles.has(style.id))
          .map(style => ({ ...style, assets: style.assets.filter(asset => !removedAssets.has(asset.id)) })));
        setTasks(all => all.filter(task => !removedStyles.has(task.styleId)));
        refreshStorage();
      }
      setSelectedRows(new Set());
    }
    setToast(`Deleted ${removedAssets.size + removedStyles.size} item${removedAssets.size + removedStyles.size === 1 ? "" : "s"}`);
  };

  /* Removing a tag from the LIBRARY, not from one asset — the server archives
     it and drops its assignments, so it is confirmed like any other delete and
     the usage count is spelled out before committing. */
  const confirmDeleteTag = (tag: BackendTag) => {
    if (!canNow("manage_tags")) return;
    setConfirmDialog({
      feature: "manage_tags", submitFeature: "manage_tags",
      title: `Delete the tag “${tag.name}”?`,
      message: tag.usageCount
        ? `It is on ${tag.usageCount} asset${tag.usageCount === 1 ? "" : "s"} and will be removed from ${tag.usageCount === 1 ? "it" : "them"}. This cannot be undone.`
        : "It is not on any asset yet. This cannot be undone.",
      confirmLabel: "Yes, delete",
      cancelLabel: "No",
      onConfirm: async () => {
        requireFeature("manage_tags");
        await styleHubTagRequest<void>(`/tags/${tag.id}`, { method: "DELETE" });
        setSavedTags(all => all.filter(item => item.id !== tag.id));
        setStyles(all => all.map(style => ({
          ...style,
          assets: style.assets.map(asset => ({
            ...asset,
            tags: asset.tags.filter(name => name.toLowerCase() !== tag.name.toLowerCase()),
          })),
        })));
        window.dispatchEvent(new Event("stylehubTagsChanged"));
        setToast(`Tag “${tag.name}” deleted`);
      },
    });
  };

  const confirmDeleteSelected = () => {
    if (!canNow("delete")) return;
    const count = selectedRows.size;
    if (!count) return;
    setConfirmDialog({
      feature: "delete", submitFeature: "delete_assets",
      title: `Delete ${count} selected ${count === 1 ? "item" : "items"}?`,
      message: "This removes the files from StyleHub and R2. It cannot be undone.",
      confirmLabel: "Yes, delete",
      cancelLabel: "No",
      onConfirm: deleteSelectedRows,
    });
  };

  useEffect(() => {
    setSelectedRows(current => {
      if (current.size === 0) return current;
      const sourceStyles = canvaWorkflowOpen ? styles : visibleStyles;
      const live = new Set(sourceStyles.flatMap(style =>
        style.assets.length
          ? style.assets.map(asset => `${style.id}:${asset.id}`)
          : [`${style.id}:empty`]));
      const kept = new Set([...current].filter(key => live.has(key)));
      return kept.size === current.size ? current : kept;
    });
  }, [visibleStyles, styles, canvaWorkflowOpen]);

  const styleBrowser = styles.length < (catalog?.counts.styles || browseTotal || 0) ? <button type="button" disabled={browsing} onClick={() => void loadMoreStyles()} className="mt-2 text-xs font-semibold text-indigo-500 disabled:opacity-50">{browsing ? "Loading styles..." : "Browse more styles"}</button> : null;
  const searchStyleCatalog = useCallback(async (search: string) => {
    if (!mountedRef.current || !featureAccessRef.current("styles")) return;
    const page = await styleHubRequest<CatalogPage>("/catalog?limit=50&query=" + encodeURIComponent(search));
    if (!mountedRef.current || !featureAccessRef.current("styles")) return;
    mergeStyles(page.items);
  }, [mergeStyles]);
  const runConfirmedAction = async () => { if (!confirmDialog || !canNow(confirmDialog.feature) || !canNow(confirmDialog.submitFeature)) return; setConfirmBusy(true); try { await confirmDialog.onConfirm(); setConfirmDialog(null) } catch (error) { setToast(error instanceof Error ? error.message : "Delete failed") } finally { setConfirmBusy(false) } };
  const saveAssetTags = async (
    styleId: string,
    asset: Asset,
    tagNames: string[],
  ) => {
    if (!canNow("asset_tags")) return;
    const style = styles.find((item) => item.id === styleId);
    try {
      const tags = await styleHubTagRequest<BackendTag[]>(
        `/assets/${encodeURIComponent(asset.id)}/tags`,
        {
          method: "PUT",
          body: JSON.stringify({ tags: tagNames, styleNumber: style?.styleNo }),
        },
      );
      const names = tags.map((tag) => tag.name);
      setStyles((all) =>
        all.map((item) =>
          item.id === styleId
            ? {
              ...item,
              assets: item.assets.map((current) =>
                current.id === asset.id
                  ? { ...current, tags: names }
                  : current,
              ),
            }
            : item,
        ),
      );
      const directory =
        await styleHubTagRequest<BackendTag[]>("/tags?limit=100");
      setSavedTags(directory);
      reloadCatalog();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to save tags");
    }
  };

  const updateTaskInBackend = async (task: Task, updates: Partial<Task>) => {
    const updatedTask: Task = { ...task, ...updates };

    // Auto-transition manager approval to "Pending Review" when status changes to Completed
    if (updates.status === "Completed" && (!task.managerApproval || task.managerApproval === "Pending Review")) {
      updatedTask.managerApproval = "Pending Review";
    }

    setTasks((prev) => prev.map((t) => (t.id === task.id ? updatedTask : t)));

    // Patch backend pipeline item if ID starts with pipe-
    if (task.id.startsWith("pipe-")) {
      const numericId = task.id.replace("pipe-", "");
      try {
        await styleHubRequest(`/api/v1/designer/pipeline/items/${numericId}`, {
          method: "PATCH",
          body: JSON.stringify({
            ...(updates.priority ? { priority: updates.priority } : {}),
            ...(updates.status ? { manual_status: updates.status, status: updates.status.toLowerCase().replace(/\s+/g, "_") } : {}),
            ...(updates.assignedTo ? { assigned_user: updates.assignedTo } : {}),
            ...(updates.due ? { due_date: updates.due } : {}),
            ...(updates.managerApproval || updatedTask.managerApproval ? { approval_status: updates.managerApproval || updatedTask.managerApproval } : {}),
          }),
        });
      } catch (err) {
        console.error("Failed to patch pipeline task in backend:", err);
      }
    }
  };

  const toolbarRange = tab === "history" ? uploadDateRange : assetDateRange;
  const toolbarDates = tab ? calendarDateFilters(toolbarRange.start, toolbarRange.end, (start, end) => {
    if (tab === "history") setUploadDateRange({ start, end });
    else { setAssetDateRange({ start, end }); setStylePage(1); setSelectedRows(new Set()); }
  }, { allowAll: true, presetsInCalendar: true, ariaLabel: tab === "history" ? "Filter by upload date" : "Filter by asset date" }) : undefined;
  const renderToolbar = (table: TableToolbarControls) => <FilterToolbar {...table} {...toolbarDates}
    updatedAt={tab ? lastUpdated[tab] : undefined}
    refresh={tab === "history"
      ? { onRefresh: () => setHistoryVersion(version => version + 1), disabled: historyLoading }
      : tab === "styles" ? { onRefresh: reloadCatalog, disabled: loading } : undefined}
    actions={<>
            {!inPanel && <div role="tablist" aria-label="Pic Bank views" className="flex items-center gap-1 rounded-md border border-dark-border bg-dark-bg p-1">
              {canStyles && <button
                role="tab"
                aria-selected={tab === "styles"}
                onClick={() => setTab("styles")}
                className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors duration-150 ${tab === "styles" ? "bg-dark-bg2 text-dark-text shadow-sm ring-1 ring-dark-border" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}
              >
                <Package size={13} /> Styles
              </button>}
              {canHistory && <button
                role="tab"
                aria-selected={tab === "history"}
                onClick={() => setTab("history")}
                className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors duration-150 ${tab === "history" ? "bg-dark-bg2 text-dark-text shadow-sm ring-1 ring-dark-border" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}
              >
                <Clock3 size={13} /> Upload History
              </button>}
            </div>}
            {uploadProgress && uploadProgressMinimized && canFeature("upload_progress") && <button onClick={() => { if (canNow("upload_progress")) setUploadProgressMinimized(false); }} className="flex h-9 min-w-44 cursor-pointer items-center gap-2 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-3 text-left">
              <Upload size={13} className="shrink-0 text-indigo-500" /><span className="min-w-0 flex-1"><span className="block truncate text-[11px] font-medium text-indigo-700 dark:text-indigo-300">{uploadProgress.paused ? "Upload paused" : "Dropbox import"}</span><span className="block truncate text-[10px] text-dark-text3">{uploadProgress.progressText}</span></span><span className="font-mono text-[10px] font-medium text-indigo-700 dark:text-indigo-300">{uploadProgress.total ? Math.round(uploadProgress.completed / uploadProgress.total * 100) : 0}%</span>
            </button>}
      {tab === "styles" && canFeature("sync_shopify") && <button type="button" className="btn-secondary" onClick={syncAll}>Sync Shopify</button>}
            <button
              onClick={() => {
                if (!canNow("canva")) return;
                setCanvaWorkflowOpen(true);
              }}
              disabled={!canFeature("canva")}
              className="flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 text-xs font-medium text-cyan-700 transition-colors duration-150 hover:bg-cyan-500/15 dark:text-cyan-300"
              title="Send StyleHub assets to Canva Whiteboard"
            >
              <span>Send to Canva</span>
            </button>
            <button
              onClick={() => { if (canNow("create_asset")) setCreateOpen(true); }}
              disabled={!canFeature("create_asset")}
              className="flex h-9 cursor-pointer items-center gap-1.5 rounded-md bg-dark-accent px-3.5 text-xs font-medium text-white shadow-sm transition-colors duration-150 hover:opacity-90"
            >
              <Plus size={14} /> Add Asset
            </button>
      {table.actions}
    </>}
  />;

  return (
    <TableControlsWorkspace scope={`stylehub.${tab}`} renderToolbar={renderToolbar}>
    <div
      ref={viewportRef}
      className="flex h-full min-h-0 w-full min-w-0 max-w-full flex-col overflow-hidden bg-dark-bg text-dark-text transition-[padding]"
      style={{ height: viewportHeight, maxHeight: viewportHeight, paddingRight: canTools ? panelLayout.open ? panelLayout.width : 48 : 0 }}
    >
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-3 pb-2 sm:p-4 sm:pb-2 theme-scrollbar">
        <header className={inPanel ? "contents" : "mb-3 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border bg-dark-bg2 px-4 py-3 shadow-sm"}>
          <div className={inPanel ? "hidden" : "flex min-w-0 items-center gap-3"}>
            {/* The same Palette glyph the sidebar uses for StyleHub, so the page and
                its nav entry read as one thing. A tinted tile with a hairline inset
                highlight, not a gradient: it sits quietly beside the title. */}
            <div className="relative grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-indigo-500/25 bg-gradient-to-b from-indigo-50 to-violet-100/70 text-indigo-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(79,70,229,0.12)] dark:from-indigo-500/15 dark:to-violet-500/10 dark:text-indigo-300 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]" aria-hidden="true">
              <Palette size={19} strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <ListingPageTitle><PanelTitle className="text-base font-semibold tracking-tight text-dark-text">Pic Bank</PanelTitle></ListingPageTitle>
              {canStyles && storageUsage && (
                <div className="mt-1 flex items-center gap-1.5 text-[10px] font-medium text-dark-text3">
                  <HardDrive size={11} className="shrink-0 text-indigo-500" />
                  <span>{formatBytes(storageUsage.usedBytes)} used</span>
                </div>
              )}
            </div>
          </div>
        </header>
        {tab === "styles" ? (
          <div className="flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col overflow-hidden">
            <div className="tdo-query-controls relative z-40 mt-2 mb-4 flex min-w-0 shrink-0 flex-wrap items-center gap-2 overflow-visible [&>div]:shrink-0">
              <div className="relative">
                <Search
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3"
                />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search exact style number..."
                  aria-label="Search exact style number"
                  className="input-field h-9 w-full pl-7"
                />
              </div>
              <CustomDropdown
                value={store}
                onChange={setStore}
                className="[&>div:first-child]:h-9 [&>div:first-child]:rounded-md"
                options={["All Stores", "TDO", "WDO", "KOS", "IM"].map((x) => ({
                  value: x,
                  label: x,
                }))}
              />
              <CustomDropdown
                value={source}
                onChange={setSource}
                className="[&>div:first-child]:h-9 [&>div:first-child]:rounded-md"
                options={[
                  "All Sources",
                  "Shopify",
                  "Internal Upload",
                  "External Link",
                ].map((x) => ({ value: x, label: x }))}
              />
              <CustomDropdown
                value={taskStatus}
                onChange={setTaskStatus}
                className="[&>div:first-child]:h-9 [&>div:first-child]:rounded-md"
                options={[
                  "All Task Status",
                  "Not Started",
                  "Work in Progress",
                  "Completed",
                ].map((x) => ({ value: x, label: x }))}
              />
              <CustomDropdown
                value={shopify}
                onChange={setShopify}
                className="[&>div:first-child]:h-9 [&>div:first-child]:rounded-md"
                options={["All", "Dashboard Only", "Shopify Product"].map(
                  (x) => ({
                    value: x,
                    label: x === "All" ? "All Shopify Status" : x,
                  }),
                )}
              />
            </div>
            {catalogError && <div role="alert" className="mb-3 flex shrink-0 items-center gap-3 rounded-md border border-rose-500/20 bg-rose-500/5 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">{catalogError}<button className="btn-secondary" onClick={reloadCatalog}>Retry</button></div>}
            {loading && catalog && <div role="status" className="mb-2 shrink-0 text-xs text-dark-text3">Loading styles...</div>}
            {matchingAssets.length > 0 && (
              <section className="mb-3 shrink-0 rounded-xl border border-dark-border bg-dark-bg2 p-3 shadow-sm">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="flex items-center gap-2 text-xs font-semibold text-dark-text">
                    <Search size={13} className="text-indigo-500" /> Matching
                    Assets
                  </h2>
                  <span title="Matching assets from the current page of styles" className="rounded-full bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
                    {matchingAssets.length} matching assets
                  </span>
                </div>
                <div className="flex gap-3 overflow-x-auto pb-1">
                  {matchingAssets.map(({ style, asset }) => (
                    <div
                      key={asset.id}
                      className="w-36 shrink-0 overflow-hidden rounded-lg border border-dark-border bg-dark-bg2 text-left transition-colors duration-150 hover:border-indigo-400"
                    >
                      <Media
                        asset={asset}
                        onClick={canFeature("viewer") ? () => openAsset(style.id, asset.id) : undefined}
                        className="h-24 w-full"
                      />
                      <div className="p-2">
                        <div className="truncate text-[11px] font-medium text-dark-text">
                          {effectiveAssetName(asset, style.styleNo)}
                        </div>
                        <div className="mt-1 truncate text-[10px] text-dark-text3">
                          {style.styleNo} · {asset.source}
                        </div>
                        {canFeature("viewer_tags") && asset.tags.length > 0 && (
                          <ul aria-label="Asset tags" className="mt-2 flex flex-wrap gap-1">
                            {asset.tags.map(tag => (
                              <li
                                key={tag}
                                className="max-w-full break-words rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] leading-4 text-indigo-700 dark:text-indigo-300"
                              >
                                {tag}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {/* Compact loading frames use a grid; keep its track from growing with custom columns. */}
            <PageLoadingBoundary className="stylehub-table-boundary" skeletonKey="stylehub" tab="styles" contentOnly scope="page" name="Pic Bank" loading={loading && !catalog} error={Boolean(catalogError)}>
            {/* Appears only once rows are picked. An always-visible Delete
                above a table is an invitation; one that arrives with a count,
                naming exactly what it will remove, is a confirmation. */}
            <StyleHubAssetGrid
              toolbarStart={canFeature("delete") ? (<>
                <span className="mr-auto inline-flex h-8 items-center rounded-md border border-indigo-200 bg-indigo-50/80 px-3 text-[12px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-500/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/10 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <span className="font-mono tabular-nums">{selectedRows.size}</span>
                  <span className="ml-1.5 font-normal opacity-80">selected</span>
                </span>
                <button type="button" disabled={!selectedRows.size} onClick={() => { setBulkSelectedTags([]); setBulkPushOpen(true); }} className="inline-flex h-8 cursor-pointer items-center rounded-md border border-indigo-300 bg-indigo-50 px-3 text-[12px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300">Bulk Push ({selectedRows.size}) <ChevronDown size={14} className="ml-1" /></button>
                {selectedRows.size > 0 && <>
                <button
                  type="button"
                  onClick={() => setSelectedRows(new Set())}
                  className="inline-flex h-8 cursor-pointer items-center rounded-md border border-slate-200 bg-slate-50/80 px-3 text-[12px] font-semibold text-slate-600 ring-1 ring-inset ring-slate-500/5 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-800 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5 dark:hover:text-dark-text"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={confirmDeleteSelected}
                  className="inline-flex h-8 cursor-pointer items-center rounded-md border border-rose-200 bg-rose-50/80 px-3 text-[12px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-500/10 transition-colors duration-150 hover:bg-rose-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/10 dark:hover:bg-rose-500/25"
                >
                  Delete
                </button>
                </>}
              </>) : undefined}
              key={String(auth.user?.id || auth.user?.email || "anonymous")}
              userKey={String(auth.user?.id || auth.user?.email || "anonymous")}
              styles={visibleStyles}
              loading={loading}
              selectedRows={selectedRows}
              setSelectedRows={setSelectedRows}
              canFeature={canFeature}
              sort={createdAtSort}
              onSort={() => setCreatedAtSort(order => order === "desc" ? "asc" : "desc")}
              onOpen={(style, asset) => asset ? openAsset(style.id, asset.id) : canNow("add_media") && setMediaStyle(style)}
              onPreview={(asset, rect) => setTableMediaPreview({ asset, x: Math.max(8, Math.min(window.innerWidth - 220, rect.right + 10)), y: Math.max(12, Math.min(window.innerHeight - 310, rect.top - 6)) })}
              onPreviewEnd={() => setTableMediaPreview(null)}
              onLightbox={asset => { void openTableMediaLightbox(asset); }}
              onAssign={(style, asset) => { if (canNow("assign_task")) setTaskTarget({ styleId: style.id, ...(asset ? { assetId: asset.id } : {}) }); }}
              onEditStyle={style => { if (canNow("edit_style")) setEditStyle(style); }}
              onSync={syncAll}
              onDelete={(style, asset) => { if (asset) void deleteAsset(asset); else void deleteRow(style.id); }}
              onVendor={(style, asset, value) => asset ? updateAssetVendor(style.id, asset, value) : updateStyle({ ...style, vendor: value })}
              onColor={(style, asset, value) => updateAssetField(style.id, asset, "color", value)}
              onCustomValue={assetEdits.saveCustom}
              formatDate={formatStyleHubDate}
            />
            </PageLoadingBoundary>
            <div className="stylehub-table-footer relative z-20 shrink-0 rounded-b-md border border-dark-border bg-dark-bg2 px-3 py-2"><ProductTablePagination page={stylePage} totalPages={stylePageCount} pageSize={stylesPerPage} totalCount={filteredTotal} noun="styles" onPageChange={page => { if (!loading) setStylePage(page); }} /></div>
          </div>
        ) : tab === "history" ? (
          <div className="min-h-0 flex-1 overflow-auto theme-scrollbar">
            {historyError && <div role="alert" className="mb-3 flex items-center justify-between gap-3 rounded-md border border-rose-500/20 bg-rose-500/5 px-3 py-2 text-xs text-dark-text2"><span>{historyError}</span><button type="button" className="btn-secondary" disabled={historyLoading} onClick={() => { setHistoryError(""); setHistoryVersion(version => version + 1); }}>Retry</button></div>}
            <PageLoadingBoundary skeletonKey="stylehub:history" tab="history" contentOnly scope="page" name="StyleHub Upload History" loading={!historyLoaded && (historyLoading || !historyError)} error={Boolean(historyError)}>
              <UploadHistoryList items={uploadHistory.filter(item => matchesTableDateRange(item.startedAt.slice(0, 10), uploadDateRange))} />
            </PageLoadingBoundary>
          </div>
        ) : <div className="p-8 text-center text-sm text-dark-text3">No StyleHub views are enabled for your account.</div>}
      </main>

      {tableMediaPreview && createPortal(
        <div className="pointer-events-none fixed z-[12000] w-[200px] overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-1.5 shadow-2xl" style={{ left: tableMediaPreview.x, top: tableMediaPreview.y }}>
          <div className="h-[260px] overflow-hidden rounded-lg bg-dark-bg3">{tableMediaPreview.asset.type === "image" ? <img src={tableMediaPreview.asset.thumbnailUrl || tableMediaPreview.asset.url} alt={effectiveAssetName(tableMediaPreview.asset)} className="h-full w-full object-contain" /> : <StyleHubVideoThumbnail src={tableMediaPreview.asset.url} alt={effectiveAssetName(tableMediaPreview.asset)} className="h-full w-full object-contain" />}</div>
          <p className="truncate px-1.5 pb-0.5 pt-1.5 text-[10px] text-dark-text2">{effectiveAssetName(tableMediaPreview.asset)}</p>
        </div>, document.body)}
      {tableMediaLightbox && createPortal(
        <div role="dialog" aria-modal="true" aria-labelledby="stylehub-media-preview-title" className="fixed inset-0 z-[12050] flex items-center justify-center bg-dark-bg/95 p-3 sm:p-6" onClick={closeTableMediaLightbox}>
          <div className="relative flex flex-col items-center max-h-full max-w-full" onClick={event => event.stopPropagation()}>
            <div className={`mb-3 flex w-full items-center justify-between gap-3 px-1 transition-all duration-300 ${
              tableMediaIsLandscape ? "max-w-[min(92vw,960px)]" : "max-w-[min(90vw,460px)]"
            }`}>
              <p id="stylehub-media-preview-title" className="truncate text-sm font-semibold text-dark-text">
                {effectiveAssetName(tableMediaLightbox.asset)} · {effectiveAssetType(tableMediaLightbox.asset)} · {tableMediaLightbox.asset.vendor || "—"} · {formatStyleHubDate(tableMediaLightbox.asset.date)}
              </p>
              <button
                type="button"
                onClick={closeTableMediaLightbox}
                aria-label="Close media preview"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-dark-bg2 text-dark-text2 border border-dark-border shadow-md transition-all hover:bg-dark-bg hover:text-dark-text hover:scale-105 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            {tableMediaLightbox.asset.type === "image" ? (
              <div className="relative flex items-center justify-center max-h-[calc(100vh-7rem)] max-w-[calc(100vw-3rem)] rounded-2xl bg-black/80 overflow-hidden shadow-2xl border border-dark-border/40">
                <img
                  src={tableMediaLightbox.mediaUrl || tableMediaLightbox.asset.thumbnailUrl || tableMediaLightbox.asset.url}
                  alt={effectiveAssetName(tableMediaLightbox.asset)}
                  className="max-h-[calc(100vh-7rem)] max-w-[calc(100vw-3rem)] min-w-[280px] min-h-[280px] object-contain rounded-2xl shadow-2xl"
                />
              </div>
            ) : (
              <div
                className={`relative flex items-center justify-center overflow-hidden rounded-2xl bg-black shadow-2xl border border-dark-border/40 transition-all duration-300 ${
                  tableMediaIsLandscape
                    ? "w-[min(92vw,960px)] aspect-video max-h-[calc(100vh-7rem)]"
                    : "h-[min(82vh,820px)] max-h-[calc(100vh-7rem)] aspect-[9/16] max-w-[min(90vw,460px)] w-auto"
                }`}
              >
                {tableMediaLightbox.mediaUrl ? (
                  <StyleHubVideo
                    src={tableMediaLightbox.mediaUrl}
                    poster={tableMediaLightbox.asset.thumbnailUrl}
                    active
                    onLoadedMetadata={(e) => {
                      setTableMediaVideoReady(tableMediaLightbox.asset.id);
                      const el = e.currentTarget;
                      if (el.videoWidth > el.videoHeight * 1.15) {
                        setTableMediaIsLandscape(true);
                      }
                    }}
                    className="h-full w-full object-contain rounded-2xl shadow-2xl"
                  />
                ) : (
                  <div className="grid h-full w-full place-items-center text-sm text-dark-text3">
                    Loading video…
                  </div>
                )}
              </div>
            )}
          </div>
        </div>, document.body)}

      {createOpen && canFeature("create_asset") && (
        <StyleForm
          canUseFeature={canFeature}
          title="Create Asset"
          savedTags={savedTags}
          tagsReady={savedTagsReady}
          onNotice={setToast}
          onDeleteTag={confirmDeleteTag}
          onClose={() => setCreateOpen(false)}
          onSave={async (data, chosenFiles, url, existing, formTags) => {
            if (!canNow("create_asset")) return;
            uploadOriginRef.current = "create_asset";
            // An existing Style Code only uploads what the user chose to add or
            // replace; skipped files never leave the browser.
            const plan = existing?.plan || { uploads: chosenFiles.map(file => ({ file, replaces: null as Asset | null })), skipped: [] };
            const files = plan.uploads.map(item => item.file);
            const totalUploads = files.length + (url ? 1 : 0);
            const showProgress = totalUploads > 1;
            if (showProgress) setUploadProgress({ completed: 0, total: totalUploads, fileName: files[0]?.name || "Preparing linked media…", status: "uploading" });
            try {
              requireFeature("create_asset");
              if (totalUploads) requireFeature("upload_media");
              if (plan.uploads.some(item => item.replaces)) requireFeature("delete_assets");
              if (url && isDropboxFolderUrl(url)) {
                if (files.length) throw new Error("Import a Dropbox folder separately from local files");
                setUploadProgressMinimized(!canNow("upload_progress"));
                setUploadProgress({ completed: 0, total: 100, fileName: "Preparing Dropbox download…", status: "uploading", progressText: "Starting import" });
                const { jobId } = await styleHubRequest<{ jobId: string }>("/import-dropbox-folder", {
                  method: "POST", body: JSON.stringify({ url, productName: data.productName, store: data.store, vendor: data.vendor, notes: data.notes }),
                });
                requireFeature("create_asset");
                requireFeature("upload_media");
                setDropboxImportJobId(jobId);
                setCreateOpen(false);
                let result: { folderName: string; styleCount: number; assetCount: number; stopped?: boolean } | undefined;
                while (!result) {
                  await new Promise((resolve) => window.setTimeout(resolve, 1000));
                  requireFeature("create_asset");
                  requireFeature("upload_media");
                  const job = await styleHubRequest<DropboxImportJob>(`/import-dropbox-folder/${jobId}`);
                  requireFeature("create_asset");
                  requireFeature("upload_media");
                  if (job.status === "failed") throw new Error(job.error || "Dropbox import failed");
                  if (job.status === "complete" && job.result) { result = job.result; break; }
                  if (job.phase === "downloading") {
                    const knownTotal = job.downloadTotalBytes > 0;
                    const downloadRatio = knownTotal ? Math.min(1, job.downloadedBytes / job.downloadTotalBytes) : 0;
                    setUploadProgress({
                      completed: knownTotal ? Math.round(downloadRatio * 100) : 0, total: knownTotal ? 100 : 0, status: "uploading",
                      fileName: "Downloading Dropbox folder…",
                      progressText: knownTotal ? `${formatBytes(job.downloadedBytes)} of ${formatBytes(job.downloadTotalBytes)} downloaded` : `${formatBytes(job.downloadedBytes)} downloaded`,
                    });
                  } else if (job.phase === "uploading") {
                    const remaining = Math.max(0, job.total - job.completed);
                    setUploadProgress({
                      completed: job.completed, total: job.total, status: "uploading",
                      fileName: job.currentFile ? `Uploading now: ${job.currentFile}` : "Scanning Dropbox media…",
                      progressText: job.total ? `${job.completed} uploaded • ${remaining} left` : "Finding images and videos",
                      canPause: true, paused: job.status === "paused" || job.status === "pausing" || Boolean(job.pauseRequested),
                    });
                  }
                }
                reloadCatalog();
                setCreateOpen(false);
                refreshStorage();
                setUploadProgress({ completed: 100, total: 100, fileName: result.stopped ? `Stopped safely; kept ${result.assetCount} uploaded assets` : `Imported ${result.assetCount} assets from ${result.styleCount} folder${result.styleCount === 1 ? "" : "s"}`, status: "complete", progressText: `${result.assetCount} assets kept` });
                setDropboxImportJobId("");
                setToast(`Imported ${result.assetCount} Dropbox assets`);
                return;
              }
              if (!existing) requireFeature("save_style");
              let saved = existing
                ? existing.style
                : await styleHubRequest<Style>("/styles", {
                  method: "POST",
                  body: JSON.stringify(data),
                });
              const uploaded: Asset[] = [];
              const replacedIds = new Set<string>();
              for (const { file, replaces } of plan.uploads) {
                requireFeature("create_asset");
                requireFeature("upload_media");
                if (showProgress) setUploadProgress({ completed: uploaded.length, total: totalUploads, fileName: file.name, status: "uploading" });
                const form = new FormData();
                form.append("file", file);
                uploaded.push(
                  await styleHubRequest<Asset>(`/styles/${saved.id}/assets`, {
                    method: "POST",
                    body: form,
                  }),
                );
                // Delete the stored file only after its replacement is safely in
                // R2, so a failed upload never leaves the style without it.
                if (replaces) {
                  requireFeature("create_asset");
                  requireFeature("upload_media");
                  requireFeature("delete_assets");
                  await styleHubRequest<void>(`/assets/${encodeURIComponent(replaces.id)}`, { method: "DELETE" });
                  replacedIds.add(replaces.id);
                }
                if (showProgress) setUploadProgress({ completed: uploaded.length, total: totalUploads, fileName: file.name, status: "uploading" });
              }
              if (url) {
                requireFeature("create_asset");
                requireFeature("upload_media");
                if (showProgress) setUploadProgress({ completed: uploaded.length, total: totalUploads, fileName: "Importing linked media…", status: "uploading" });
                uploaded.push(
                  await styleHubRequest<Asset>(
                    `/styles/${saved.id}/import-url`,
                    { method: "POST", body: JSON.stringify({ url }) },
                  ),
                );
              }
              /* Tags chosen on the form are applied once the assets exist —
                 they could not be applied earlier because the assets are created
                 by this very upload. Failures are tolerated per asset: the files
                 are already safely in R2, and losing a tag must not read as a
                 failed upload. */
              if (formTags?.length && uploaded.length) {
                for (const asset of uploaded) {
                  if (!canNow("create_asset") || !canNow("asset_tags")) break;
                  try {
                    await styleHubTagRequest<void>(`/assets/${encodeURIComponent(asset.id)}/tags`, {
                      method: "PUT",
                      body: JSON.stringify({ tags: formTags, styleNumber: saved.styleNo }),
                    });
                    asset.tags = Array.from(new Set([...(asset.tags || []), ...formTags]));
                  } catch {
                    /* keep going; the upload itself succeeded */
                  }
                }
                window.dispatchEvent(new Event("stylehubTagsChanged"));
              }
              saved = existing
                ? { ...saved, assets: [...saved.assets.filter(asset => !replacedIds.has(asset.id)), ...uploaded] }
                : { ...saved, assets: uploaded };
              if (!canNow("create_asset")) return;
              invalidateStyleHubCache();
              mergeStyles([saved]);
              reloadCatalog();
              setCreateOpen(false);
              if (uploaded.length || replacedIds.size) refreshStorage();
              const added = uploaded.length - replacedIds.size;
              const summary = [
                replacedIds.size ? `${replacedIds.size} replaced` : "",
                added > 0 ? `${added} added` : "",
                plan.skipped.length ? `${plan.skipped.length} skipped` : "",
              ].filter(Boolean).join(", ");
              setToast(existing
                ? `Style ${saved.styleNo}: ${summary || "nothing changed"}`
                : `Asset created${uploaded.length ? ` with ${uploaded.length} file${uploaded.length === 1 ? "" : "s"}` : ""}`,
              );
              if (showProgress) setUploadProgress({ completed: totalUploads, total: totalUploads, fileName: "All assets uploaded to R2", status: "complete" });
            } catch (error) {
              if (canNow("create_asset") && canNow("upload_media") && (showProgress || isDropboxFolderUrl(url))) setUploadProgress(current => ({ completed: current?.completed || 0, total: current?.total || totalUploads, fileName: current?.fileName || "Upload", status: "error", error: error instanceof Error ? error.message : "Upload failed", progressText: current?.total ? `Failed at ${current.completed} of ${current.total} files` : current?.progressText }));
              setDropboxImportJobId("");
              setToast(
                error instanceof Error
                  ? error.message
                  : "Unable to create asset",
              );
            }
          }}
        />
      )}
      {shopifySyncOpen && canFeature("sync_shopify") && (
        <ShopifySyncModal
          canUseFeature={canFeature}
          onClose={() => setShopifySyncOpen(false)}
          onComplete={(result) => {
            setShopifySyncOpen(false);
            reloadCatalog();
            setToast(`${result.vendors.join(", ")}: ${result.urlsInserted} Shopify URL${result.urlsInserted === 1 ? "" : "s"} saved, ${result.urlsUpdated} updated`);
          }}
        />
      )}
      {editStyle && canFeature("edit_style") && (
        <StyleForm
          canUseFeature={canFeature}
          title={`Edit ${editStyle.styleNo}`}
          initial={editStyle}
          savedTags={savedTags}
          tagsReady={savedTagsReady}
          onNotice={setToast}
          onDeleteTag={confirmDeleteTag}
          onClose={() => setEditStyle(null)}
          onSave={async (data) => {
            if (!canNow("edit_style")) return;
            try {
              await updateStyle({
                ...editStyle,
                ...data,
                shopifyStatus: data.shopifyId
                  ? "Shopify Product"
                  : "Dashboard Only",
              });
              setEditStyle(null);
            } catch (error) {
              setToast(
                error instanceof Error
                  ? error.message
                  : "Unable to update style",
              );
            }
          }}
        />
      )}
      {mediaStyle && canFeature("add_media") && (
        <MediaModal
          canUseFeature={canFeature}
          style={mediaStyle}
          onClose={() => setMediaStyle(null)}
          onAdd={(assets) => {
            if (!canNow("add_media")) return;
            setStyles((all) =>
              all.map((s) =>
                s.id === mediaStyle.id
                  ? { ...s, assets: [...s.assets, ...assets] }
                  : s,
              ),
            );
            setMediaStyle(null);
            refreshStorage();
            setToast(
              `${assets.length} media asset${assets.length === 1 ? "" : "s"} added`,
            );
          }}
          onNotice={setToast}
          onProgress={progress => { if (canNow("add_media") && canNow("upload_media")) { uploadOriginRef.current = "add_media"; setUploadProgress(progress); } }}
        />
      )}
      {bulkPushOpen && (
        <Modal title={`Bulk Push · ${selectedRows.size} selected assets`} onClose={() => setBulkPushOpen(false)} wide fill>
          <div className="flex h-full min-h-0 flex-col p-6">
            <div className="order-1 mb-4 flex gap-1 border-b border-dark-border">
              {([['tags','Add Tags']] as const).map(([id, label]) => <button key={id} type="button" onClick={() => setBulkPushTab(id)} className={`border-b-2 px-3 py-2 text-xs font-semibold ${bulkPushTab === id ? "border-indigo-500 text-indigo-600 dark:text-indigo-300" : "border-transparent text-dark-text3"}`}>{label}</button>)}
            </div>
            <div className="order-3 mt-4 max-h-[32vh] overflow-auto rounded-lg border border-dark-border">
              <ColorableTable id="StyleHubPage-1"><table className="w-full text-left text-xs"><thead className="bg-dark-bg2 text-dark-text3"><tr><th className="px-2 py-2.5">Style</th><th className="px-2 py-2.5">Vendor</th><th className="px-2 py-2.5">Media</th><th className="px-2 py-2.5">Type</th><th className="px-2 py-2.5">Asset Tags</th><th className="px-2 py-2.5">Created At</th></tr></thead><tbody>{selectedAssetTargets.map(({ style, asset }) => <tr key={asset.id} className="border-t border-dark-border/50 h-[52px]"><td className="px-2 py-2 font-mono">{effectiveAssetName(asset, style.styleNo)}</td><td className="px-2 py-2">{visibleStyleHubVendor(asset.vendor || style.vendor) || "—"}</td><td className="px-2 py-2"><div className="flex items-center gap-2"><div role="button" tabIndex={0} onMouseEnter={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setTableMediaPreview({ asset, x: Math.min(window.innerWidth - 220, rect.right + 10), y: Math.max(12, Math.min(window.innerHeight - 280, rect.top - 6)) }); }} onMouseLeave={() => setTableMediaPreview(null)} onClick={() => { void openTableMediaLightbox(asset); }} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); void openTableMediaLightbox(asset); } }} className="h-9 w-9 shrink-0 cursor-pointer overflow-hidden rounded border border-dark-border transition-transform hover:scale-110 hover:shadow-lg">{asset.type === "image" ? <img src={asset.thumbnailUrl || asset.url} alt={effectiveAssetName(asset, style.styleNo)} className="h-full w-full object-cover" /> : <StyleHubVideoThumbnail src={asset.url} alt={effectiveAssetName(asset, style.styleNo)} className="h-full w-full object-cover" />}</div><span className="max-w-[150px] truncate">{effectiveAssetName(asset, style.styleNo)}</span></div></td><td className="px-2 py-2"><span className={`inline-flex rounded-md px-2 py-0.5 text-[10px] font-semibold capitalize ${asset.type === "video" ? "bg-violet-500/10 text-violet-700 dark:text-violet-300" : "bg-sky-500/10 text-sky-700 dark:text-sky-300"}`}>{effectiveAssetType(asset)}</span></td><td className="px-2 py-2"><div className="flex flex-wrap gap-1">{asset.tags.length ? asset.tags.slice(0, 3).map(tag => <span key={tag} className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px]">{tag}</span>) : "—"}</div></td><td className="px-2 py-2">{asset.date || "—"}</td></tr>)}</tbody></table></ColorableTable>
            </div>
            <div className="order-2 min-h-0 flex-1 overflow-auto rounded-lg border border-dark-border bg-dark-bg3/30 p-4">
            {bulkPushTab === "tags" && <div className="space-y-3"><div className="hidden grid-cols-2 gap-3"><div className="rounded-lg border border-dark-border bg-dark-bg2 p-3"><label className="mb-2 block text-xs font-semibold">Add tag to selected assets</label><div className="flex gap-2"><input value={bulkAddTagDraft} onChange={event => setBulkAddTagDraft(event.target.value)} placeholder="Tag name" className="min-w-0 flex-1 rounded-md border border-dark-border bg-dark-bg px-3 py-2 text-xs" /><button type="button" disabled={!canFeature("asset_tags") || !bulkAddTagDraft.trim()} onClick={() => { const tag = bulkAddTagDraft.trim(); void Promise.all(selectedAssetTargets.map(target => saveAssetTags(target.style.id, target.asset, Array.from(new Set([...target.asset.tags, tag]))))); setBulkAddTagDraft(""); }} className="btn-primary h-8 px-3 text-xs">Add</button></div></div><div className="rounded-lg border border-dark-border bg-dark-bg2 p-3"><label className="mb-2 block text-xs font-semibold">Remove tag from selected assets</label><div className="flex gap-2"><input value={bulkRemoveTagDraft} onChange={event => setBulkRemoveTagDraft(event.target.value)} placeholder="Tag name" className="min-w-0 flex-1 rounded-md border border-dark-border bg-dark-bg px-3 py-2 text-xs" /><button type="button" disabled={!canFeature("asset_tags") || !bulkRemoveTagDraft.trim()} onClick={() => { const tag = bulkRemoveTagDraft.trim().toLowerCase(); void Promise.all(selectedAssetTargets.map(target => saveAssetTags(target.style.id, target.asset, target.asset.tags.filter(current => current.toLowerCase() !== tag)))); setBulkRemoveTagDraft(""); }} className="btn-secondary h-8 px-3 text-xs">Remove</button></div></div></div><StyleHubTagTopics canApplyTags={canFeature("asset_tags")} canManageTopics={canFeature("edit_tag_topics")} canCreateTags={canFeature("manage_tags")} selected={bulkSelectedTags} onSave={async tags => { const previous = bulkSelectedTags; const added = tags.filter(tag => !previous.some(current => current.toLowerCase() === tag.toLowerCase())); const removed = previous.filter(tag => !tags.some(current => current.toLowerCase() === tag.toLowerCase())); setBulkSelectedTags(tags); if (!added.length && !removed.length) return; await Promise.all(selectedAssetTargets.map(target => { const withoutRemoved = target.asset.tags.filter(current => !removed.some(tag => tag.toLowerCase() === current.toLowerCase())); const merged = [...withoutRemoved]; added.forEach(tag => { if (!merged.some(current => current.toLowerCase() === tag.toLowerCase())) merged.push(tag); }); return saveAssetTags(target.style.id, target.asset, merged); })); }} onNotice={setToast} /><button type="button" onClick={() => { confirmDeleteSelected(); setBulkPushOpen(false); }} className="w-full rounded-lg border border-rose-300/60 bg-rose-50/60 px-4 py-3 text-left text-sm font-semibold text-rose-700">Delete selected assets</button></div>}
            
            </div>
          </div>
        </Modal>
      )}      {taskTarget && canFeature("assign_task") && (
        <TaskModal
          canUseFeature={canFeature}
          styleBrowser={styleBrowser}
          styles={styles}
          assignees={assignees}
          target={taskTarget}
          onClose={() => setTaskTarget(null)}
          onSave={(task) => {
            if (!canNow("assign_task")) return;
            setTasks((all) => [...all, task]);
            setTaskTarget(null);
            setToast("Task assigned");
          }}
        />
      )}
      {canTools && <ErrorBoundary>
        <PanelHost
          canEdit={canArrange}
          layout={panelLayout}
          setLayout={setPanelLayout}
          saving={panelSaving}
          draggedLibId={draggedLibId}
          onLibDropped={() => setDraggedLibId(null)}
          onAddWidget={addPanelWidget}
          onToggleSearch={() => window.dispatchEvent(new CustomEvent("toggleGlobalSearch"))}
          boardData={panelData}
        />
      </ErrorBoundary>}
      {viewer && canFeature("viewer") && (
        <AssetViewer
          canUseFeature={canFeature}
          user={auth.user}
          viewer={viewer}
          styles={styles}
          tasks={tasks}
          savedTags={savedTags}
          onDeleteTag={confirmDeleteTag}
          assignees={assignees}
          onUpdateTask={updateTaskInBackend}
          onNotice={setToast}
          onClose={() => setViewer(null)}
          onSelect={(assetId) => { if (canNow("viewer")) setViewer({ ...viewer, assetId }); }}
          onSaveTags={saveAssetTags}
          onAssign={(target) => { if (canNow("assign_task")) setTaskTarget(target); }}
          onDelete={deleteAsset}
          onDownload={downloadAsset}
          onMediaEdited={mediaEdited}
          onUpdateAssetField={updateAssetField}
          onCustomValue={canFeature("edit_asset_fields") ? assetEdits.saveCustom : undefined}
          panelOpen={panelLayout.open}
          panelWidth={panelLayout.open ? panelLayout.width : 48}
          panelData={panelData}
        />
      )}
      {canvaWorkflowOpen && canFeature("canva") && (
        <CanvaWorkflowModal
          canUseFeature={canFeature}
          styleBrowser={styleBrowser}
          onSearchStyles={searchStyleCatalog}
          styles={styles}
          selectedRows={selectedRows}
          onChangeSelectedRows={setSelectedRows}
          onClose={() => setCanvaWorkflowOpen(false)}
          onNotice={setToast}
        />
      )}
      <ConfirmDialog
        open={Boolean(confirmDialog && canFeature(confirmDialog.feature))}
        canConfirm={Boolean(confirmDialog && canFeature(confirmDialog.submitFeature))}
        size="md"
        title={confirmDialog?.title ?? ""}
        detail={confirmDialog?.message}
        confirmLabel={confirmDialog?.confirmLabel ?? "Delete"}
        cancelLabel={confirmDialog?.cancelLabel ?? "Cancel"}
        busy={confirmBusy}
        onCancel={() => !confirmBusy && setConfirmDialog(null)}
        onConfirm={() => void runConfirmedAction()}
      />
      {uploadProgress && !uploadProgressMinimized && canFeature("upload_progress") && <UploadProgressDialog progress={uploadProgress} onClose={() => { setUploadProgress(null); setUploadProgressMinimized(false); }} onMinimize={uploadProgress.status === "uploading" ? () => setUploadProgressMinimized(true) : undefined} onPause={dropboxImportJobId && canFeature("upload_media") ? () => {
        if (!canNow("upload_progress") || !canNow("upload_media") || !canNow("create_asset")) return;
        const shouldPause = !uploadProgress.paused;
        setUploadProgress(current => current ? { ...current, paused: shouldPause, fileName: shouldPause ? "Pausing after the current file…" : "Resuming upload…" } : current);
        void styleHubRequest(`/import-dropbox-folder/${dropboxImportJobId}/${shouldPause ? "pause" : "resume"}`, { method: "POST" }).catch((error) => {
          setUploadProgress(current => current ? { ...current, paused: !shouldPause } : current);
          setToast(error instanceof Error ? error.message : "Unable to change upload state");
        });
      } : undefined} onStop={dropboxImportJobId && uploadProgress.paused && canFeature("upload_media") ? () => {
        if (!canNow("upload_progress") || !canNow("upload_media") || !canNow("create_asset")) return;
        setUploadProgress(current => current ? { ...current, paused: false, canPause: false, fileName: "Stopping safely and keeping uploaded assets…" } : current);
        void styleHubRequest(`/import-dropbox-folder/${dropboxImportJobId}/stop`, { method: "POST" }).catch((error) => {
          setUploadProgress(current => current ? { ...current, paused: true, canPause: true } : current);
          setToast(error instanceof Error ? error.message : "Unable to stop upload");
        });
      } : undefined} />}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-[11000] flex ${
            typeof toast === "object" ? "flex-col items-start gap-1" : "items-center gap-2"
          } rounded-2xl border px-4 py-3 text-xs shadow-2xl transition-all ${
            typeof toast === "object" && toast.type === "error"
              ? "border-rose-500/30 bg-slate-900/95 text-rose-300"
              : typeof toast === "object" && toast.type === "info"
              ? "border-sky-500/30 bg-slate-900/95 text-sky-300"
              : "border-emerald-500/30 bg-slate-900/95 text-emerald-300"
          }`}
        >
          <div className="flex items-center gap-2 font-bold">
            {typeof toast === "object" && toast.type === "error" ? (
              <X size={15} className="text-rose-400 shrink-0" />
            ) : typeof toast === "object" && toast.type === "info" ? (
              <Info size={15} className="text-sky-400 shrink-0" />
            ) : (
              <Check size={15} className="text-emerald-400 shrink-0" />
            )}
            <span>{typeof toast === "string" ? toast : toast.title}</span>
          </div>
          {typeof toast === "object" && toast.detail && (
            <div className="font-mono text-[11px] text-slate-300 opacity-95 pl-6 select-all break-all">
              {toast.detail}
            </div>
          )}
        </div>
      )}
    </div>
    </TableControlsWorkspace>
  );
}

function UploadHistoryList({ items }: { items: UploadHistoryItem[] }) {
  return <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-dark-border2 dark:bg-dark-bg2/50"><div className="border-b border-slate-200 p-4 dark:border-dark-border2"><h2 className="text-sm font-black">Upload History</h2><p className="mt-1 text-xs text-dark-text3">Dropbox imports, progress, source, completion time, and failure details.</p></div><div className="overflow-x-auto"><ProductTableView id="StyleHubPage-2" label="Upload history"><table className="w-full min-w-[900px] text-left text-xs"><thead><tr>{([["When", "slate"], ["Source", "cyan"], ["Collection", "indigo"], ["Progress", "sky"], ["Status", "emerald"], ["Details", "violet"]] as [string, HeaderTone][]).map(([name, tone]) => <th key={name} className="sticky top-0 z-10 border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 backdrop-blur-md"><ColumnPill label={name} tone={tone} /></th>)}</tr></thead><tbody className="divide-y divide-dark-border/50">{items.map(item => <tr className="h-10" key={item.id}><td className="whitespace-nowrap px-2 py-2">{new Date(item.startedAt).toLocaleString()}</td><td className="max-w-56 px-2 py-2"><a href={item.sourceUrl} target="_blank" rel="noreferrer" className="block truncate font-bold text-indigo-500 hover:underline" title={item.sourceUrl}>{item.sourceType}</a></td><td className="px-2 py-2 font-bold">{item.sourceName || "—"}</td><td className="whitespace-nowrap px-2 py-2">{item.completedFiles} / {item.totalFiles || "?"}</td><td className="px-2 py-2"><span className={`rounded-full px-2 py-1 text-[10px] font-black ${item.status === "complete" ? "bg-emerald-500/10 text-emerald-500" : item.status === "failed" ? "bg-rose-500/10 text-rose-500" : item.status === "paused" ? "bg-amber-500/10 text-amber-500" : "bg-indigo-500/10 text-indigo-500"}`}>{item.status}</span></td><td className="max-w-sm px-2 py-2 text-dark-text3">{item.error || item.finishedAt ? item.error || `Finished ${new Date(item.finishedAt as string).toLocaleString()}` : "In progress"}</td></tr>)}{!items.length && <tr><td colSpan={6} className="px-4 py-12 text-center text-dark-text3">No upload history yet.</td></tr>}</tbody></table></ProductTableView></div></section>;
}

type StyleHubFeatureAccess = (name: string) => boolean;

// Keep asynchronous form continuations tied to the live page grant and mount.
function useStyleHubFeatureAccess(canUseFeature: StyleHubFeatureAccess) {
  const live = useRef(canUseFeature);
  live.current = canUseFeature;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return useCallback((name: string) => mounted.current && live.current(name), []);
}

function ShopifySyncModal({ onClose, onComplete, canUseFeature = () => true }: { onClose: () => void; onComplete: (result: ShopifySyncResult) => void; canUseFeature?: StyleHubFeatureAccess }) {
  const canNow = useStyleHubFeatureAccess(canUseFeature);
  const [stores, setStores] = useState<string[]>([]);
  const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [vendorsByStore, setVendorsByStore] = useState<Record<string, string[]>>({});
  const [selectedVendors, setSelectedVendors] = useState<string[]>([]);
  const [loadingStores, setLoadingStores] = useState(true);
  const [loadingVendors, setLoadingVendors] = useState(false);
  const [refreshingVendors, setRefreshingVendors] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [vendorDropdownOpen, setVendorDropdownOpen] = useState(false);
  const vendorButtonRef = useRef<HTMLButtonElement>(null);
  const vendorMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void styleHubRequest<{ stores: string[] }>("/shopify/stores")
      .then(({ stores: rows }) => setStores(rows))
      .catch((e) => setError(e instanceof Error ? e.message : "Unable to load Shopify stores"))
      .finally(() => setLoadingStores(false));
  }, []);

  useEffect(() => {
    setSelectedVendors([]);
    setVendorDropdownOpen(false);
    setVendorsByStore({});
    if (!selectedStores.length) return;
    setLoadingVendors(true); setError("");
    void styleHubRequest<{ vendorsByStore: Record<string, string[]> }>("/shopify/vendors", {
      method: "POST", body: JSON.stringify({ stores: selectedStores }),
    }).then(({ vendorsByStore }) => setVendorsByStore(vendorsByStore))
      .catch((e) => setError(e instanceof Error ? e.message : "Unable to load vendors"))
      .finally(() => setLoadingVendors(false));
  }, [selectedStores]);

  useEffect(() => {
    if (!vendorDropdownOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!vendorButtonRef.current?.contains(target) && !vendorMenuRef.current?.contains(target)) setVendorDropdownOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [vendorDropdownOpen]);

  const refreshVendors = async () => {
    if (!canNow("sync_shopify") || !canNow("sync_vendors") || !selectedStores.length) return;
    setRefreshingVendors(true); setError("");
    try {
      const result = await styleHubRequest<{ vendorsByStore: Record<string, string[]> }>("/shopify/vendors/refresh", { method: "POST", body: JSON.stringify({ stores: selectedStores }) });
      setVendorsByStore(result.vendorsByStore); setSelectedVendors([]);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to refresh vendors") } finally { setRefreshingVendors(false) }
  };

  const vendors = useMemo(() => {
    const unique = new Map<string, string>();
    Object.values(vendorsByStore).flat().forEach(vendor => { if (!unique.has(vendor.toLowerCase())) unique.set(vendor.toLowerCase(), vendor) });
    return Array.from(unique.values()).sort((a, b) => a.localeCompare(b));
  }, [vendorsByStore]);
  const vendorMenuRect = vendorButtonRef.current?.getBoundingClientRect();
  const toggle = (value: string, current: string[], set: (next: string[]) => void) => set(current.includes(value) ? current.filter(x => x !== value) : [...current, value]);
  const run = async () => {
    if (!canNow("sync_shopify") || !canNow("sync_shopify_run")) return;
    setSyncing(true); setError("");
    try {
      const result = await styleHubRequest<ShopifySyncResult>("/shopify/sync", {
        method: "POST", body: JSON.stringify({ stores: selectedStores, vendors: selectedVendors }),
      });
      if (canNow("sync_shopify") && canNow("sync_shopify_run")) onComplete(result);
    } catch (e) { setError(e instanceof Error ? e.message : "Shopify sync failed") } finally { setSyncing(false) }
  };
  return <PageOverlay><div className="theme-overlay fixed inset-0 z-[10020] grid place-items-center p-4">
    <div className="flex h-[min(720px,88vh)] w-full max-w-4xl flex-col rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
      <header className="flex items-center justify-between border-b border-dark-border px-5 py-4">
        <div><h2 className="text-base font-black">Sync Shopify URLs</h2><p className="mt-1 text-xs text-dark-text3">Save media URLs in StyleHub only. No files are copied to R2.</p></div>
        <button onClick={onClose} disabled={syncing} className="rounded-lg p-2 hover:bg-dark-bg3"><X size={18} /></button>
      </header>
      <div className="min-h-0 flex-1 space-y-6 overflow-auto p-6">
        <section>
          <div className="mb-2 flex items-center justify-between"><h3 className="text-xs font-black uppercase tracking-wide text-dark-text3">Stores</h3>{stores.length > 0 && <button onClick={() => setSelectedStores(selectedStores.length === stores.length ? [] : stores)} className="text-xs font-bold text-indigo-400">{selectedStores.length === stores.length ? "Clear all" : "Select all"}</button>}</div>
          <div className="flex flex-wrap gap-2">{<PageLoadingBoundary loading={Boolean(loadingStores)} compact skeleton={<PageSkeleton name="stores" variant="detail" className="!min-h-0 !h-auto"><div className="flex flex-wrap gap-2 p-1"><SkBlock width={90} height={32} /><SkBlock width={110} height={32} /><SkBlock width={90} height={32} /></div></PageSkeleton>}>{(loadingStores) ? null : (<div className="flex flex-wrap gap-2">{(stores.map(item => <button key={item} onClick={() => toggle(item, selectedStores, setSelectedStores)} className={`rounded-lg border px-3 py-2 text-xs font-bold ${selectedStores.includes(item) ? "border-indigo-500 bg-indigo-500/15 text-indigo-400" : "border-dark-border hover:bg-dark-bg3"}`}>{selectedStores.includes(item) && <Check size={12} className="mr-1 inline" />}{item}</button>))}</div>)}</PageLoadingBoundary>}</div>
        </section>
        <section>
          <h3 className="mb-2 text-xs font-black uppercase tracking-wide text-dark-text3">Vendors</h3>
          <div className="relative">
            <button ref={vendorButtonRef} type="button" disabled={!selectedStores.length || loadingVendors} onClick={() => setVendorDropdownOpen(open => !open)} className="flex w-full items-center justify-between rounded-lg border border-dark-border bg-dark-bg px-3 py-2.5 text-left text-xs font-bold disabled:opacity-50">
              <span>{loadingVendors ? "Loading vendors…" : selectedVendors.length ? `${selectedVendors.length} vendor${selectedVendors.length === 1 ? "" : "s"} selected` : "Select vendors"}</span>
              <ChevronRight size={14} className={`transition-transform ${vendorDropdownOpen ? "rotate-90" : ""}`} />
            </button>
            {vendorDropdownOpen && !loadingVendors && vendorMenuRect && createPortal(<div ref={vendorMenuRef} className="fixed z-[11050] max-h-60 overflow-auto rounded-xl border border-dark-border bg-dark-bg2 p-1.5 shadow-2xl" style={{ left: vendorMenuRect.left, top: window.innerHeight - vendorMenuRect.bottom < 260 ? Math.max(8, vendorMenuRect.top - 244) : vendorMenuRect.bottom + 4, width: vendorMenuRect.width }}>
              {vendors.map(item => {
                const checked = selectedVendors.includes(item);
                return <button key={item} type="button" onClick={() => toggle(item, selectedVendors, setSelectedVendors)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs hover:bg-dark-bg3">
                  <span className={`grid h-4 w-4 place-items-center rounded border ${checked ? "border-indigo-500 bg-indigo-500 text-white" : "border-dark-border2"}`}>{checked && <Check size={11} />}</span>{item}
                </button>;
              })}
              {!vendors.length && <p className="px-3 py-3 text-xs text-dark-text3">No vendors found.</p>}
            </div>, document.body)}
          </div>
<div className="mt-2 flex justify-end"><button aria-busy={Boolean(refreshingVendors)} type="button" disabled={!canUseFeature("sync_vendors") || !selectedStores.length || refreshingVendors} onClick={() => void refreshVendors()} className="flex items-center gap-1.5 text-[10px] font-bold text-indigo-400 disabled:opacity-50"><RefreshCw size={11} />{refreshingVendors ? "Refreshing from Shopify…" : "Refresh vendors from Shopify"}</button></div>
          {selectedVendors.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{selectedVendors.map(item => <span key={item} className="flex items-center gap-1 rounded-full bg-indigo-500/10 py-1 pl-2 pr-1 text-[10px] font-semibold text-indigo-400">{item}<button type="button" onClick={() => setSelectedVendors(current => current.filter(vendor => vendor !== item))} title={`Remove ${item}`} aria-label={`Remove ${item}`} className="grid h-4 w-4 place-items-center rounded-full hover:bg-indigo-500/20 hover:text-indigo-200"><X size={10} /></button></span>)}</div>}
        </section>
        {error && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-400">{error}</div>}
      </div>
      <footer className="flex justify-end gap-2 border-t border-dark-border px-5 py-4"><button onClick={onClose} disabled={syncing} className="rounded-lg border border-dark-border px-4 py-2 text-xs font-bold">Cancel</button><button aria-busy={Boolean(syncing)} onClick={() => void run()} disabled={!canUseFeature("sync_shopify_run") || syncing || loadingVendors || !selectedStores.length || !selectedVendors.length} className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-black text-white disabled:cursor-not-allowed disabled:opacity-50"><RefreshCw size={13} />{syncing ? "Syncing URLs…" : "Sync selected"}</button></footer>
    </div>
  </div></PageOverlay>;
}

function TaskList({
  tasks,
  styles,
  onOpen,
  onStatus,
}: {
  tasks: Task[];
  styles: Style[];
  onOpen: (task: Task) => void;
  onStatus: (id: string, s: TaskStatus) => void;
}) {
  return (
    <>
      <div className="mb-5">
        <PanelTitle className="text-xl font-bold">Task List</PanelTitle>
        <p className="mt-1 text-sm text-dark-text3">
          Track work assigned to individual style assets.
        </p>
      </div>
      <div className="overflow-visible rounded-xl border border-dark-border bg-dark-bg2">
        <ColorableTable id="StyleHubPage-3"><table className="w-full table-fixed text-left">
          <colgroup>
            <col className="w-[19%]" />
            <col className="w-[9%]" />
            <col className="w-[22%]" />
            <col className="w-[12%]" />
            <col className="w-[12%]" />
            <col className="w-[10%]" />
            <col className="w-[16%]" />
          </colgroup>
          <thead>
            <tr className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] uppercase text-dark-text3">
              {[
                "Task",
                "Style",
                "Asset",
                "Assigned To",
                "Due",
                "Priority",
                "Status",
              ].map((h) => (
                <th key={h} className="truncate px-2 py-2.5">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => {
              const s = styles.find((x) => x.id === t.styleId);
              const a = s?.assets.find((x) => x.id === t.assetId);
              return (
                <tr
                  key={t.id}
                  className="border-b border-dark-border/50 last:border-0 hover:bg-dark-bg3/50 h-10"
                >
                  <td className="min-w-0 px-2 py-2">
                    <button
                      onClick={() => onOpen(t)}
                      className="block max-w-full truncate font-semibold hover:text-indigo-400"
                    >
                      {t.type}
                    </button>
                    <div className="mt-1 truncate text-[10px] text-dark-text3">
                      {t.output}
                    </div>
                  </td>
                  <td className="truncate px-2 text-xs">{s?.styleNo || t.styleNo}</td>
                  <td className="min-w-0 px-2">
                    <div
                      className="flex min-w-0 cursor-pointer items-center gap-2 text-xs hover:text-indigo-400"
                      onClick={() => onOpen(t)}
                    >
                      {a && (
                        <Media
                          asset={a}
                          onClick={() => onOpen(t)}
                          className="h-9 w-8 shrink-0 rounded"
                        />
                      )}
                      <span className="truncate">{a ? effectiveAssetName(a, s?.styleNo) : ""}</span>
                    </div>
                  </td>
                  <td className="truncate px-2 text-xs">{t.assignedTo}</td>
                  <td className="truncate px-2 text-xs">{t.due}</td>
                  <td
                    className={`truncate px-2 text-xs font-semibold ${t.priority === "Urgent" ? "text-red-400" : t.priority === "High" ? "text-amber-400" : ""}`}
                  >
                    {t.priority}
                  </td>
                  <td className="px-2">
                    <CustomDropdown
                      value={t.status}
                      onChange={(value) => onStatus(t.id, value as TaskStatus)}
                      options={[
                        "Not Started",
                        "Work in Progress",
                        "Completed",
                      ].map((x) => ({ value: x, label: x }))}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></ColorableTable>
      </div>
    </>
  );
}

type StyleReview = ReturnType<typeof useExistingStyleReview>;

/* ── Style Code typeahead ──────────────────────────────────────────────────
 * Firing a request per keystroke is what this exists to prevent, but a plain
 * trailing debounce is the wrong shape here: it shows NOTHING while the user is
 * typing, which on a slow connection reads as a dead field.
 *
 * So: LEADING edge, then a cooldown, then one trailing flush.
 *   - Under 2 characters nothing happens at all — one character matches most of
 *     the catalogue, so it is pure cost with no signal.
 *   - The first qualifying keystroke fires IMMEDIATELY, so a result is already
 *     on screen while typing continues.
 *   - Every keystroke inside the cooldown is absorbed; no request is made.
 *   - When the cooldown ends, ONE request goes out for whatever the field holds
 *     by then, so the list always settles on the final value.
 *
 * Typing "1", "2", "8", "0" quickly therefore costs two requests ("12" and the
 * flush for "1280"), not four — and never one per key.
 */
const STYLE_SUGGEST_MIN = 2;
const STYLE_SUGGEST_COOLDOWN_MS = 3000;

interface StyleSuggestion {
  id: string;
  styleNo: string;
  productName: string;
  assetCount: number;
  vendor?: string;
  source: "stylehub" | "products";
}

function useStyleSuggest(raw: string, enabled: boolean) {
  const query = raw.trim();
  const active = enabled && query.length >= STYLE_SUGGEST_MIN;
  const [items, setItems] = useState<StyleSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  /* The query the newest request was issued for. A slow reply for "12" must not
     overwrite a fast reply for "1280" — without this the list can settle on a
     stale answer even though every request was aborted correctly. */
  const inFlightFor = useRef("");
  const lastFiredAt = useRef(0);
  const controller = useRef<AbortController | null>(null);

  const fetchNow = useCallback(async (value: string) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    inFlightFor.current = value;
    lastFiredAt.current = Date.now();
    setLoading(true);
    try {
      const [styleHubItems, productItems] = await Promise.all([
        styleHubRequest<Omit<StyleSuggestion, "source">[]>(
          `/styles/suggest?q=${encodeURIComponent(value)}&limit=8`,
          { signal: abort.signal },
        ).catch(() => []),
        api.suggestProductStyles(value).catch(() => []),
      ]);
      const seen = new Set<string>();
      const found = [
        ...styleHubItems.map((item) => ({ ...item, source: "stylehub" as const })),
        ...productItems.map((item) => ({
          id: `products:${item.style_number}:${item.vendor}`,
          styleNo: item.style_number,
          productName: item.product_name,
          assetCount: 0,
          vendor: item.vendor,
          source: "products" as const,
        })),
      ].filter((item) => {
        const styleKey = item.styleNo.trim().toLowerCase();
        const key = item.source === "products"
          ? `${styleKey}:${item.vendor?.trim().toLowerCase() || ""}`
          : styleKey;
        if (!styleKey || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (inFlightFor.current === value) setItems(found);
    } catch {
      // Aborted or failed: a typeahead that cannot reach the server simply has
      // no suggestions. Never surface this as an error over the form.
      if (inFlightFor.current === value) setItems([]);
    } finally {
      if (inFlightFor.current === value) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) {
      controller.current?.abort();
      inFlightFor.current = "";
      setItems([]);
      setLoading(false);
      return;
    }
    const waited = Date.now() - lastFiredAt.current;
    if (waited >= STYLE_SUGGEST_COOLDOWN_MS) {
      void fetchNow(query);
      return;
    }
    // Inside the cooldown: absorb this keystroke and flush once it expires.
    const timer = window.setTimeout(() => void fetchNow(query), STYLE_SUGGEST_COOLDOWN_MS - waited);
    return () => window.clearTimeout(timer);
  }, [active, query, fetchNow]);

  useEffect(() => () => controller.current?.abort(), []);

  return { items, loading, active };
}

/** Add Asset duplicate review. When the typed Style Code already exists, each
 * chosen file is paired with a stored asset (see lib/stylehubReplace) and
 * same-size pairs are hashed to find byte-identical files. `checking` stays
 * true until both lookups settle, so the form never submits on a stale answer. */
function useExistingStyleReview(styleNo: string, files: File[]) {
  const code = styleNo.trim();
  const [style, setStyle] = useState<Style | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [lookup, setLookup] = useState<"idle" | "done" | "failed">("idle");
  const [choices, setChoices] = useState<Record<number, ReplaceChoice>>({});
  const [identical, setIdentical] = useState<ReadonlySet<number>>(new Set());
  const [comparing, setComparing] = useState<ReadonlySet<number>>(new Set());
  const [previews, setPreviews] = useState<string[]>([]);

  useEffect(() => {
    setStyle(null);
    setLookup("idle");
    setLookingUp(Boolean(code && files.length));
    if (!code || !files.length) return;
    let live = true;
    const timer = window.setTimeout(() => {
      styleHubRequest<CatalogPage>(`/catalog?limit=50&query=${encodeURIComponent(code)}`, { cacheMs: 0 })
        .then(page => {
          if (!live) return;
          setStyle(page.items.find(item => item.styleNo.trim().toLowerCase() === code.toLowerCase()) || null);
          setLookup("done");
        })
        .catch(() => { if (live) setLookup("failed"); })
        .finally(() => { if (live) setLookingUp(false); });
    }, 350);
    return () => { live = false; window.clearTimeout(timer); };
  }, [code, files.length]);

  useEffect(() => {
    const urls = files.map(file => URL.createObjectURL(file));
    setPreviews(urls);
    setChoices({});
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [files]);

  const pairs = useMemo(() => pairWithStored(files, style?.assets || []), [files, style]);

  useEffect(() => {
    const candidates = files.flatMap((file, index) => {
      const stored = pairs[index];
      return stored && mayBeIdentical(file, stored) ? [{ index, file, stored }] : [];
    });
    setIdentical(new Set());
    setComparing(new Set(candidates.map(item => item.index)));
    let live = true;
    void (async () => {
      for (const { index, file, stored } of candidates) {
        try {
          const sha256 = await fileSha256(file);
          const { same } = await styleHubRequest<{ same: boolean }>(`/assets/${encodeURIComponent(stored.id)}/same-content`, {
            method: "POST", body: JSON.stringify({ sha256, byteSize: file.size }),
          });
          if (live && same) setIdentical(current => new Set(current).add(index));
        } catch {
          // Unknown is treated as different: the user still chooses Skip or Replace.
        }
        if (live) setComparing(current => { const next = new Set(current); next.delete(index); return next; });
      }
    })();
    return () => { live = false; };
  }, [files, pairs]);

  const plan = useMemo(() => planUploads(files, style?.assets || [], choices, identical), [files, style, choices, identical]);
  return {
    code, style, lookup, pairs, identical, comparing, previews, choices, plan,
    checking: lookingUp || comparing.size > 0,
    choose: (index: number, choice: ReplaceChoice) => setChoices(current => ({ ...current, [index]: choice })),
  };
}

function ReviewThumb({ src, video, name }: { src: string; video: boolean; name: string }) {
  return (
    <div className="grid aspect-[3/4] w-24 shrink-0 place-items-center overflow-hidden rounded-lg border border-dark-border bg-dark-bg3">
      {!video && src
        ? <img src={src} alt={name} loading="lazy" decoding="async" className="h-full w-full object-contain" />
        : <Film size={20} className="text-dark-text3" />}
    </div>
  );
}

function ReviewFile({ label, tone, src, video, name, styleNo, size, href, canPreview = true }: {
  label: string; tone: HeaderTone; src: string; video: boolean; name: string; styleNo: string; size?: number; href: string;
  canPreview?: boolean;
}) {
  const previewAccessRef = useRef(canPreview);
  previewAccessRef.current = canPreview;
  useEffect(() => { previewAccessRef.current = canPreview; return () => { previewAccessRef.current = false; }; }, []);
  return (
    <div className="flex min-w-0 flex-col gap-3 p-4">
      <ColumnPill label={label} tone={tone} />
      <div className="flex min-w-0 gap-3">
        <ReviewThumb src={src} video={video} name={name} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <p className="truncate text-sm font-medium text-dark-text" title={name}>{name}</p>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-dark-text3">
            <span className="rounded bg-dark-bg3 px-1.5 py-0.5 font-mono text-dark-text2">{styleNo}</span>
            {size ? <span>{formatBytes(size)}</span> : null}
          </div>
          {href && (
            <a href={canPreview ? href : undefined} target="_blank" rel="noopener noreferrer"
              aria-disabled={!canPreview} tabIndex={canPreview ? undefined : -1}
              onClick={event => { if (!previewAccessRef.current) event.preventDefault(); }}
              onAuxClick={event => { if (!previewAccessRef.current) event.preventDefault(); }}
              className="mt-auto inline-flex w-fit items-center gap-1 text-xs font-medium text-indigo-600 transition-colors duration-150 hover:text-indigo-500 dark:text-indigo-300">
              View full size <ExternalLink size={12} />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

const REVIEW_OPTION: Record<ReplaceChoice, { title: string; hint: string }> = {
  upload: { title: "Upload", hint: "Add it as a new asset" },
  skip: { title: "Skip", hint: "Keep what is stored" },
  replace: { title: "Replace", hint: "Upload, then remove the stored file" },
};

/** Canva-style review: stored file | new file | what to do. */
function UploadReview({ files, review, disabled, canReplace = true, canPreview = true }: {
  files: File[]; review: StyleReview; disabled: boolean; canReplace?: boolean; canPreview?: boolean;
}) {
  const styleNo = review.style?.styleNo || review.code;
  const matched = review.pairs.some(Boolean);
  /* Two different "nothing matched" answers, and the user acts on them
     differently: a style with no media at all is simply new, while a style that
     HAS media none of which shares these names means the names are the thing to
     check. They read the same without this. */
  const storedCount = review.style?.assets.length ?? 0;
  const heading = matched ? "Review possible duplicates" : "Files to upload";
  return (
    <section aria-label={heading} className="mt-4 overflow-hidden rounded-xl border border-dark-border bg-dark-bg">
      <header className="flex flex-wrap items-center gap-3 border-b border-dark-border bg-dark-bg2 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-dark-text">{heading}</h3>
          <p className="mt-0.5 text-xs text-dark-text3">
            {review.lookup === "failed"
              ? "Could not check what is already stored for this style."
              : matched
                ? `Style ${styleNo} already has files with these names. Choose what happens to each one.`
                : storedCount
                  ? `Style ${styleNo} has ${storedCount} stored file${storedCount === 1 ? "" : "s"}, none named like these. All ${files.length} will be added.`
                  : `No existing image for style ${styleNo}. All ${files.length} file${files.length === 1 ? "" : "s"} will be added.`}
          </p>
        </div>
        {review.checking
          ? <span className="inline-flex items-center gap-1.5 rounded-full border border-dark-border bg-dark-bg3 px-2.5 py-1 text-[11px] font-medium text-dark-text2"><RefreshCw size={11} /> Checking</span>
          : review.lookup === "failed"
            ? <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">Check failed</span>
            : matched
              ? <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">Possible duplicate</span>
              : <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">No duplicates</span>}
      </header>
      <div className="space-y-3 p-3">
        {files.map((file, index) => {
          const stored = review.pairs[index];
          const same = review.identical.has(index);
          const options: readonly ReplaceChoice[] = !stored ? ["upload", "skip"] : same ? ["skip"] : ["skip", "replace"];
          const picked = review.choices[index];
          const choice = picked && options.includes(picked) ? picked : options[0];
          return (
            <div key={`${file.name}-${index}`}
              className="grid overflow-hidden rounded-lg border border-dark-border bg-dark-bg2 shadow-sm md:grid-cols-[1fr_1fr_minmax(220px,0.8fr)] md:divide-x md:divide-dark-border">
              {stored ? (
                <div className="relative">
                  <ReviewFile label="Stored file" tone="slate" canPreview={canPreview}
                    src={stored.thumbnailUrl || stored.url} video={stored.type !== "image"} name={stored.fileName}
                    styleNo={styleNo} size={stored.byteSize} href={stored.url} />
                  {/* A pair only ever gets here by matching on FILE NAME, so the
                     name is never the open question — the CONTENTS are. All three
                     answers are stated, because the one that used to be silent is
                     the one that actually needs explaining: a file with the same
                     name but different bytes showed no badge at all, leaving the
                     user to guess why they were being asked anything. */}
                  {(() => {
                    const status = review.comparing.has(index)
                      ? { tone: "border-dark-border bg-dark-bg3 text-dark-text3", icon: <RefreshCw size={10} />, title: "Comparing", caption: "Checking file contents" }
                      : same
                        ? { tone: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", icon: <Check size={10} />, title: "Exact file match", caption: "Same file contents" }
                        : { tone: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300", icon: <AlertTriangle size={10} />, title: "Same name", caption: "Different file contents" };
                    return (
                      <div className="absolute right-4 top-4 flex max-w-[60%] flex-col items-end gap-1 text-right">
                        <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${status.tone}`}>
                          {status.icon} {status.title}
                        </span>
                        <span className="text-[10px] leading-tight text-dark-text3">{status.caption}</span>
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <div className="flex flex-col gap-3 p-4">
                  <ColumnPill label="Stored file" tone="slate" />
                  <div className="grid flex-1 place-items-center rounded-lg border border-dashed border-dark-border px-4 py-6 text-center">
                    <div>
                      <Images size={18} className="mx-auto text-dark-text3" />
                      <p className="mt-2 text-xs text-dark-text3">
                        {storedCount ? "No image with this name" : "No existing image for this style"}
                      </p>
                    </div>
                  </div>
                </div>
              )}
              <div className="border-t border-dark-border md:border-t-0">
                <ReviewFile label="New file" tone="indigo" canPreview={canPreview}
                  src={review.previews[index] || ""} video={file.type.startsWith("video/")} name={file.name}
                  styleNo={styleNo} size={file.size} href={review.previews[index] || ""} />
              </div>
              <fieldset disabled={disabled} className="flex flex-col gap-3 border-t border-dark-border p-4 md:border-t-0">
                <legend className="sr-only">What would you like to do with {file.name}?</legend>
                <ColumnPill label="Action" tone="emerald" />
                <div className="space-y-2">
                  {options.map(option => {
                    const selected = choice === option;
                    return (
                      <label key={option}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 transition-colors duration-150 ${selected ? "border-indigo-500/60 bg-indigo-500/10" : "border-dark-border hover:bg-dark-bg3"}`}>
                        <input
                          type="radio"
                          name={`review-${index}`}
                          checked={selected}
                          disabled={option === "replace" && !canReplace}
                          onChange={() => { if (option !== "replace" || canReplace) review.choose(index, option); }}
                          className="mt-0.5 h-4 w-4 accent-indigo-600"
                        />
                        <span className="min-w-0">
                          <span className="block text-xs font-medium text-dark-text">{REVIEW_OPTION[option].title}</span>
                          <span className="block text-[11px] text-dark-text3">{REVIEW_OPTION[option].hint}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                {same && <p className="text-[11px] text-dark-text3">Identical contents, so it can only be skipped.</p>}
              </fieldset>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function StyleForm({
  title,
  initial,
  savedTags,
  tagsReady = true,
  onNotice,
  onDeleteTag,
  onClose,
  onSave,
  canUseFeature = () => true,
}: {
  title: string;
  initial?: Style;
  /** The tag library, so the form's picker offers the same list as the Tags tab. */
  savedTags: BackendTag[];
  tagsReady?: boolean;
  canUseFeature?: StyleHubFeatureAccess;
  onNotice: (message: string) => void;
  onDeleteTag: (tag: BackendTag) => void;
  onClose: () => void;
  onSave: (
    data: Omit<Style, "id" | "assets" | "shopifyStatus">,
    files: File[],
    url: string,
    existing?: { style: Style; plan: UploadPlan<File, Asset> },
    tags?: string[],
  ) => Promise<void>;
}) {
  const canNow = useStyleHubFeatureAccess(canUseFeature);
  const [data, setData] = useState({
    styleNo: initial?.styleNo || "",
    productName: initial?.productName || "",
    shopifyId: initial?.shopifyId || "",
    store: initial?.store || ("TDO" as Store),
    vendor: initial?.vendor || "",
    notes: initial?.notes || "",
  });
  /* Tags chosen on the form. The assets do not exist yet — they are uploaded on
     save — so the tags are held here and applied to every uploaded asset once
     the style and its files are in. Same picker as the Tags tab, so creating a
     tag here also adds it to the library. */
  const [formTags, setFormTags] = useState<string[]>([]);

  /* ── Vendor dropdown with infinite scroll ───────────────────────────── */
  const MULTI_TAG_VENDORS = ["dress outlet", "kos couture"];
  const isMultiTagVendor = MULTI_TAG_VENDORS.includes(data.vendor.trim().toLowerCase());
  const [vendorList, setVendorList] = useState<{ vendor: string; count: number }[]>([]);
  const [vendorSearch, setVendorSearch] = useState("");
  const [vendorOpen, setVendorOpen] = useState(false);
  const [vendorPage, setVendorPage] = useState(1);
  const vendorRef = useRef<HTMLDivElement>(null);
  const VENDOR_PAGE_SIZE = 30;

  useEffect(() => {
    let cancelled = false;
    api.getVendors().then((res) => {
      const list = ((res || []) as { vendor: string; count: number }[]).filter(({ vendor }) => !isHiddenStyleHubVendor(vendor));
      if (!cancelled) setVendorList(list);
    }).catch(() => { /* graceful — falls back to free text */ });
    return () => { cancelled = true; };
  }, []);

  const filteredVendors = useMemo(() => {
    const q = vendorSearch.trim().toLowerCase();
    if (!q) return vendorList;
    return vendorList.filter((v) => v.vendor.toLowerCase().includes(q));
  }, [vendorList, vendorSearch]);

  const visibleVendors = filteredVendors.slice(0, vendorPage * VENDOR_PAGE_SIZE);

  /* Close vendor dropdown when clicking outside */
  useEffect(() => {
    if (!vendorOpen) return;
    const handler = (e: MouseEvent) => {
      if (vendorRef.current && !vendorRef.current.contains(e.target as Node)) setVendorOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [vendorOpen]);
  const [files, setFiles] = useState<File[]>([]);
  const [folderName, setFolderName] = useState("");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const review = useExistingStyleReview(initial ? "" : data.styleNo, files);
  /* Suggestions are for Add Asset only. Editing a style means its code is
     already settled, so offering to replace it there invites a mistake. */
  const [styleFieldFocused, setStyleFieldFocused] = useState(false);
  const [suggestDismissed, setSuggestDismissed] = useState(false);
  const suggest = useStyleSuggest(initial ? "" : data.styleNo, !initial);
  const suggestOpen = suggest.active && styleFieldFocused && !suggestDismissed
    && !(suggest.items.length === 1 && suggest.items[0].styleNo === data.styleNo.trim());
  // Shown for every chosen file once the Style Code lookup settles, whether
  // the style is new or already stored.
  const reviewing = Boolean(review.code && files.length && review.lookup !== "idle");
  /* Many files per Add Asset. Chosen files ADD to the selection rather than
     replacing it, so "Add more files" and a second drop both work; the same
     file picked twice is dropped, since two identical rows would only ask the
     user the same question twice. */
  const chooseFiles = (chosen: FileList | File[] | null | undefined) => {
    const picked = Array.from(chosen || []);
    if (!picked.length) return;
    const media = picked.filter(isMediaFile);
    setFiles(current => {
      const seen = new Set(current.map(fileKey));
      const added: File[] = [];
      for (const file of media) {
        const key = fileKey(file);
        if (seen.has(key)) continue;
        seen.add(key);
        added.push(file);
      }
      return added.length ? [...current, ...added] : current;
    });
    const rejected = picked.length - media.length;
    setError(rejected ? `Skipped ${rejected} file${rejected === 1 ? "" : "s"} that ${rejected === 1 ? "is" : "are"} not an image or video` : "");
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canNow(initial ? "edit_style" : "create_asset") || !canNow("save_style") || saving || review.checking || review.lookup === "failed") return;
    if ((files.length || url.trim()) && !canNow("upload_media")) { setError("Media upload access is not available."); return; }
    if (review.plan.uploads.some(item => item.replaces) && !canNow("delete_assets")) { setError("Replacing stored files requires delete access. Choose Skip for those files."); return; }
    const remoteFolderName = folderNameFromSharedUrl(url);
    const dropboxFolder = isDropboxFolderUrl(url);
    const styleName = data.styleNo.trim() || folderName.trim() || remoteFolderName;
    const vendorName = visibleStyleHubVendor(vendorOpen ? vendorSearch : data.vendor);
    if (!styleName && !dropboxFolder) {
      setError("Enter a Style Code, or use a Dropbox folder link containing its folder name");
      return;
    }
    if (initial && !vendorName) {
      setError("Vendor Name is required");
      return;
    }
    setError("");
    setSaving(true);
    try {
      await onSave(
        {
          ...data,
          styleNo: styleName,
          productName: data.productName.trim(),
          vendor: vendorName,
          shopifyId: data.shopifyId.trim() || undefined,
        },
        files,
        url.trim(),
        review.style && !dropboxFolder ? { style: review.style, plan: review.plan } : undefined,
        canNow("asset_tags") ? formTags : [],
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose} wide={!initial} fill={!initial}>
      <form onSubmit={submit} className={initial ? "" : "flex min-h-0 flex-1 flex-col"}>
        <div className={`grid gap-4 overflow-y-auto p-6 theme-scrollbar sm:grid-cols-2 ${initial ? "max-h-[72vh]" : "min-h-0 flex-1 content-start"}`}>
          <div>
            <label className={label} htmlFor="stylehub-style-code">Style Code</label>
            <div className="relative">
              <input
                id="stylehub-style-code"
                disabled={saving}
                value={data.styleNo}
                autoComplete="off"
                role="combobox"
                aria-expanded={suggestOpen}
                aria-controls="stylehub-style-suggest"
                onFocus={() => setStyleFieldFocused(true)}
                /* Blur is deferred so a click on an option lands before the
                   list unmounts; mousedown alone would fight the input focus. */
                onBlur={() => window.setTimeout(() => setStyleFieldFocused(false), 120)}
                onKeyDown={(event) => { if (event.key === "Escape" && suggestOpen) { event.stopPropagation(); setSuggestDismissed(true); } }}
                onChange={(e) => { setSuggestDismissed(false); setData({ ...data, styleNo: e.target.value }); }}
                className={field}
              />
              {suggestOpen && (suggest.items.length > 0 || suggest.loading) && (
                <ul
                  id="stylehub-style-suggest"
                  role="listbox"
                  className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 max-h-56 overflow-y-auto rounded-md border border-dark-border bg-dark-bg2 py-1 shadow-xl theme-scrollbar"
                >
                  {suggest.items.length === 0 ? (
                    <li className="px-3 py-2 text-[11px] text-dark-text3">Searching…</li>
                  ) : suggest.items.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={item.styleNo === data.styleNo.trim()}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setData((current) => ({
                            ...current,
                            styleNo: item.styleNo,
                            productName: current.productName || item.productName || "",
                            vendor: current.vendor || visibleStyleHubVendor(item.vendor) || "",
                          }));
                          setSuggestDismissed(true);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left transition-colors duration-150 hover:bg-dark-bg3"
                      >
                        <span className="min-w-0">
                          <span className="block font-mono text-xs font-semibold text-dark-text">{item.styleNo}</span>
                          {item.productName && (
                            <span className="block truncate text-[11px] text-dark-text3">{item.productName}</span>
                          )}
                          {item.source === "products" && (
                            <span className="block truncate text-[11px] text-dark-text3">
                              {item.vendor ? `Products: ${item.vendor}` : "Products"}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 rounded-full border border-dark-border bg-dark-bg3 px-2 py-0.5 font-mono text-[10px] tabular-nums text-dark-text2">
                          {item.source === "products" ? "Products" : `${item.assetCount} file${item.assetCount === 1 ? "" : "s"}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <label className={`${label} mt-3`}>
              Notes <span className="font-normal text-dark-text3">optional</span>
            </label>
            <input
              disabled={saving}
              value={data.notes}
              onChange={(e) => setData({ ...data, notes: e.target.value })}
              className={field}
            />
            <label className={`${label} mt-3`}>
              Shopify Product ID{" "}
              <span className="font-normal text-dark-text3">optional</span>
            </label>
            <input
              disabled={saving}
              value={data.shopifyId}
              onChange={(e) => setData({ ...data, shopifyId: e.target.value })}
              className={field}
            />
          </div>
          <div>
            <label className={label}>
              Product Name{" "}
              <span className="font-normal text-dark-text3">optional</span>
            </label>
            <input
              disabled={saving}
              value={data.productName}
              onChange={(e) =>
                setData({ ...data, productName: e.target.value })
              }
              className={field}
            />
            <label className={`${label} mt-3`}>
              Vendor Name {initial ? <span className="text-rose-600">*</span> : <span className="font-normal text-dark-text3">(optional)</span>}
            </label>
            <div ref={vendorRef} className="relative">
              <input
                disabled={saving}
                required={Boolean(initial)}
                value={vendorOpen ? vendorSearch : data.vendor}
                placeholder={vendorOpen ? "Search vendors..." : "Select or type vendor"}
                onFocus={() => { setVendorOpen(true); setVendorSearch(data.vendor); setVendorPage(1); }}
                onChange={(e) => {
                  const vendor = e.target.value;
                  setVendorSearch(vendor);
                  if (!initial) setData(current => ({ ...current, vendor }));
                  setVendorPage(1);
                  if (!vendorOpen) setVendorOpen(true);
                }}
                onBlur={() => {
                  /* Delay so click on option registers before close */
                  window.setTimeout(() => {
                    if (!vendorRef.current?.contains(document.activeElement)) {
                      setVendorOpen(false);
                      /* If user typed something not in the list, keep it as free text */
                      if (vendorSearch.trim() && vendorSearch !== data.vendor) {
                        setData((d) => ({ ...d, vendor: vendorSearch.trim() }));
                      }
                    }
                  }, 150);
                }}
                className={field}
                autoComplete="off"
              />
              {data.vendor && !vendorOpen && (
                <button
                  type="button"
                  onClick={() => {
                    setData((d) => ({ ...d, vendor: "" }));
                    setFormTags([]);
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-dark-text3 transition-colors hover:text-dark-text"
                  aria-label="Clear vendor"
                >
                  <X size={14} />
                </button>
              )}
              {vendorOpen && (
                <ul
                  className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 max-h-56 overflow-y-auto rounded-md border border-dark-border bg-dark-bg2 py-1 shadow-xl theme-scrollbar"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 20 && visibleVendors.length < filteredVendors.length) {
                      setVendorPage((p) => p + 1);
                    }
                  }}
                >
                  {visibleVendors.length === 0 ? (
                    <li className="px-3 py-2 text-[11px] text-dark-text3">
                      {vendorList.length === 0 ? "Loading vendors…" : "No vendors found"}
                    </li>
                  ) : visibleVendors.map((v) => (
                    <li key={v.vendor}>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setData((d) => ({ ...d, vendor: v.vendor }));
                          setVendorOpen(false);
                          setVendorSearch("");
                          /* Enforce tag limit when vendor changes */
                          const isMulti = MULTI_TAG_VENDORS.includes(v.vendor.trim().toLowerCase());
                          if (!isMulti) setFormTags((tags) => tags.slice(0, 1));
                        }}
                        className={`flex w-full cursor-pointer items-center px-3 py-2 text-left transition-colors duration-150 hover:bg-dark-bg3 ${data.vendor === v.vendor ? "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300" : ""}`}
                      >
                        <span className="truncate text-xs font-medium text-dark-text">{v.vendor}</span>
                      </button>
                    </li>
                  ))}
                  {visibleVendors.length < filteredVendors.length && (
                    <li className="px-3 py-1.5 text-center text-[10px] text-dark-text3">Scroll for more…</li>
                  )}
                </ul>
              )}
            </div>
          </div>
          <div className="sm:col-span-2">
            <label className={`${label}`}>Tags</label>
            <div className="relative z-20">
              <SavedTagPicker
                canEdit={canUseFeature("asset_tags")}
                canCreateTags={canUseFeature("manage_tags")}
                canDeleteTags={canUseFeature("manage_tags")}
                tags={savedTags}
                tagsReady={tagsReady}
                selected={formTags}
                onAdd={(tag) => {
                  setFormTags((current) => {
                    if (current.some((t) => t.toLowerCase() === tag.toLowerCase())) return current;
                    /* If not a multi-tag vendor, replace the existing tag */
                    if (!isMultiTagVendor) return [tag];
                    return [...current, tag];
                  });
                }}
                onNotice={onNotice}
                onDeleteTag={onDeleteTag}
              />
            </div>
            {formTags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {formTags.map((tag) => (
                  <span key={tag} className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50/80 px-2 py-0.5 text-[11px] font-medium text-indigo-700 ring-1 ring-inset ring-indigo-500/10 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/10">
                    {tag}
                    <button
                      type="button"
                      onClick={() => setFormTags((current) => current.filter((t) => t !== tag))}
                      aria-label={`Remove ${tag}`}
                      className="cursor-pointer opacity-60 transition-opacity duration-150 hover:opacity-100"
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
          {!initial && (
            <>
              <div className="sm:col-span-2">
                <label className={label}>Upload images or videos to R2</label>
                <div
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (!saving) setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDragging(false);
                    if (saving) return;
                    chooseFiles(event.dataTransfer.files);
                  }}
                  className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 text-center transition-colors duration-150 ${files.length ? "min-h-24" : "min-h-40"} ${dragging ? "border-indigo-400 bg-indigo-500/10" : "border-dark-border2 bg-dark-bg"}`}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-dark-text2">
                    <ImagePlus size={17} className="text-indigo-500" />
                    Drop images or videos here
                  </div>
                  <div className="mt-3 flex items-center gap-2">
                    <button type="button" disabled={saving} onClick={() => fileInput.current?.click()} className="cursor-pointer rounded-md border border-dark-border2 bg-dark-bg2 px-3 py-1.5 text-xs font-medium text-dark-text2 transition-colors duration-150 hover:border-indigo-400 hover:text-indigo-600 disabled:opacity-50 dark:hover:text-indigo-300">{files.length ? "Add more files" : "Select files"}</button>
                  </div>
                  <input ref={fileInput} type="file" accept="image/*,video/*" multiple className="hidden" disabled={saving} onChange={(event) => { chooseFiles(event.target.files); event.target.value = ""; }} />
                </div>
                {files.length > 0 && !reviewing && (
                  <div className="mt-2 flex max-h-20 flex-wrap gap-1.5 overflow-y-auto">
                    {files.map((file, index) => (
                      <span
                        key={`${file.name}-${index}`}
                        className="flex items-center gap-1 rounded-lg bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2"
                      >
                        {file.name} · {formatBytes(file.size)}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            setFiles((current) =>
                              current.filter((_, i) => i !== index),
                            )
                          }
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {reviewing && <UploadReview files={files} review={review} disabled={saving || !canUseFeature("upload_media")} canReplace={canUseFeature("delete_assets")} canPreview={canUseFeature("upload_preview")} />}
              </div>
              <div className="sm:col-span-2">
                <label className={label}>
                  Import direct image/video link{" "}
                  <span className="font-normal text-dark-text3">optional</span>
                </label>
                <div className="relative">
                  <Link2
                    size={15}
                    className="absolute left-3 top-3 text-dark-text3"
                  />
                  <input
                    type="url"
                    disabled={saving}
                    value={url}
                    onChange={(e) => {
                      const nextUrl = e.target.value;
                      const detected = folderNameFromSharedUrl(nextUrl);
                      setUrl(nextUrl);
                      if (detected) {
                        setFolderName(detected);
                        setData((current) => current.styleNo.trim() ? current : { ...current, styleNo: detected });
                      }
                    }}
                    placeholder="https://example.com/image.jpg"
                    className="input-field h-9 w-full pl-7"
                  />
                </div>
                <p className="mt-1.5 text-[10px] text-dark-text3">
                  Direct media links are copied into R2. Public Dropbox folder links import supported media recursively.
                </p>
                {folderNameFromSharedUrl(url) && (
                  <p className="mt-1.5 text-[10px] font-semibold text-indigo-400">
                    Dropbox folder: {folderNameFromSharedUrl(url)}
                  </p>
                )}
              </div>
            </>
          )}
          {error && (
            <p className="sm:col-span-2 rounded-lg bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-400">
              {error}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-dark-border px-6 py-4">
          {reviewing && (
            <p role="status" className="mr-auto flex items-center gap-2 rounded-md border border-dark-border bg-dark-bg px-3 py-2 text-xs font-medium text-dark-text2">
              <Info size={14} className="text-indigo-500" />
              {review.plan.uploads.length} file{review.plan.uploads.length === 1 ? "" : "s"} to upload
              <span>•</span>
              {review.plan.skipped.length} skipped
            </p>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="btn-secondary h-9"
          >
            Cancel
          </button>
          <button
            disabled={!canUseFeature("save_style") || ((files.length > 0 || !!url.trim()) && !canUseFeature("upload_media")) || saving || review.checking || review.lookup === "failed"}
            className="btn-primary h-9 disabled:opacity-50"
          >
            {saving
              ? "Creating & uploading…"
              : review.checking
                ? "Checking files…"
                : reviewing
                  ? "Continue upload"
                  : initial
                ? "Save Changes"
                : "Create Asset"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function MediaModal({
  style,
  onClose,
  onAdd,
  onNotice,
  onProgress,
  canUseFeature = () => true,
}: {
  style: Style;
  onClose: () => void;
  onAdd: (a: Asset[]) => void;
  onNotice: (message: string) => void;
  onProgress: (progress: UploadProgressState | null) => void;
  canUseFeature?: StyleHubFeatureAccess;
}) {
  const canNow = useStyleHubFeatureAccess(canUseFeature);
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [url, setUrl] = useState("");
  const [drag, setDrag] = useState(false);
  const [uploading, setUploading] = useState(false);
  const add = async () => {
    if (!canNow("add_media") || !canNow("upload_media")) return;
    setUploading(true);
    const total = files.length + (url.trim() ? 1 : 0); const showProgress = total > 1;
    if (showProgress) onProgress({ completed: 0, total, fileName: files[0]?.name || "Preparing link…", status: "uploading" });
    try {
      const added: Asset[] = [];
      for (const file of files) {
        if (!canNow("add_media") || !canNow("upload_media")) return;
        if (showProgress) onProgress({ completed: added.length, total, fileName: file.name, status: "uploading" });
        const form = new FormData();
        form.append("file", file);
        added.push(
          await styleHubRequest<Asset>(`/styles/${style.id}/assets`, {
            method: "POST",
            body: form,
          }),
        );
        if (!canNow("add_media") || !canNow("upload_media")) return;
        if (showProgress) onProgress({ completed: added.length, total, fileName: file.name, status: "uploading" });
      }
      if (url.trim()) {
        if (!canNow("add_media") || !canNow("upload_media")) return;
        const mediaType = /\.(mp4|webm|mov)(\?|$)/i.test(url)
          ? "video"
          : "image";
        added.push(
          await styleHubRequest<Asset>(`/styles/${style.id}/external-assets`, {
            method: "POST",
            body: JSON.stringify({ url: url.trim(), mediaType }),
          }),
        );
      }
      if (!canNow("add_media") || !canNow("upload_media")) return;
      if (added.length) onAdd(added);
      if (showProgress) onProgress({ completed: total, total, fileName: "All assets uploaded to R2", status: "complete" });
    } catch (error) {
      if (!canNow("add_media") || !canNow("upload_media")) return;
      if (showProgress) onProgress({ completed: 0, total, fileName: "Upload", status: "error", error: error instanceof Error ? error.message : "Upload failed" });
      onNotice(
        error instanceof Error ? error.message : "Unable to upload media",
      );
    } finally {
      setUploading(false);
    }
  };
  return (
    <Modal title={`Add Media · ${style.styleNo}`} onClose={onClose}>
      <div className="p-6">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            setFiles([...files, ...Array.from(e.dataTransfer.files)]);
          }}
          onClick={() => input.current?.click()}
          className={`cursor-pointer rounded-xl border-2 border-dashed p-8 text-center ${drag ? "border-indigo-400 bg-indigo-500/10" : "border-dark-border2 bg-dark-bg"}`}
        >
          <Upload className="mx-auto mb-3 text-indigo-400" />
          <div className="text-sm font-semibold">
            Drop images or videos here
          </div>
          <div className="mt-1 text-xs text-dark-text3">
            or click to browse multiple files
          </div>
          <input
            ref={input}
            type="file"
            multiple
            accept="image/*,video/*"
            className="hidden"
            onChange={(e) =>
              setFiles([...files, ...Array.from(e.target.files || [])])
            }
          />
        </div>
        {files.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {files.map((f, i) => (
              <span
                key={`${f.name}${i}`}
                className="flex items-center gap-2 rounded-lg bg-dark-bg3 px-2.5 py-1.5 text-[11px]"
              >
                {f.name}
                <button
                  onClick={() => setFiles(files.filter((_, x) => x !== i))}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="my-4 flex items-center gap-3 text-[10px] uppercase text-dark-text3">
          <span className="h-px flex-1 bg-dark-border" />
          or external URL
          <span className="h-px flex-1 bg-dark-border" />
        </div>
        <div className="relative">
          <Link2 size={15} className="absolute left-3 top-3 text-dark-text3" />
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/media.jpg"
            className="input-field h-9 w-full pl-7"
          />
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-dark-border px-6 py-4">
        <button onClick={onClose} className="btn-secondary h-9">
          Cancel
        </button>
        <button
          onClick={add}
          disabled={!canUseFeature("upload_media") || uploading || (!files.length && !url.trim())}
          className="btn-primary h-9 disabled:opacity-40"
        >
          <ImagePlus size={14} /> Add Media
        </button>
      </div>
    </Modal>
  );
}

function TaskModal({
  styleBrowser,
  styles,
  assignees,
  target,
  onClose,
  onSave,
  canUseFeature = () => true,
}: {
  styleBrowser: React.ReactNode;
  styles: Style[];
  assignees: string[];
  target: { styleId: string; assetId?: string };
  onClose: () => void;
  onSave: (t: Task) => void;
  canUseFeature?: StyleHubFeatureAccess;
}) {
  const canNow = useStyleHubFeatureAccess(canUseFeature);
  const [styleId, setStyleId] = useState(target.styleId);
  const current = styles.find((s) => s.id === styleId);
  const [assetId, setAssetId] = useState(
    target.assetId || current?.assets[0]?.id || "",
  );
  const [type, setType] = useState("Designer Work");
  const [assignedTo, setAssignedTo] = useState("");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState<Priority>("Normal");
  const [instructions, setInstructions] = useState("");
  const [output, setOutput] = useState("");
  const [saveError, setSaveError] = useState("");
  const [savingTask, setSavingTask] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (canNow("assign_task") && canNow("assign_submit") && assetId && assignedTo && !savingTask) {
      setSavingTask(true);
      setSaveError("");
      const selectedAsset = current?.assets.find((a) => a.id === assetId);
      let saved: { id: number };
      try {
        saved = await styleHubRequest<{ id: number }>("/api/v1/designer/pipeline/items", {
          method: "POST",
          body: JSON.stringify({
            connectionKey: "DEFAULT",
            imageLabel: type,
            style: current?.styleNo || "",
            assignedUser: assignedTo,
            priority: priority,
            manualStatus: "Not Started",
            dueDate: due,
            note: instructions ? `${instructions}${output ? ` | Output: ${output}` : ""}` : (output ? `Output: ${output}` : ""),
            imageUrl: selectedAsset?.url || "",
            sourceModule: "stylehub",
          }),
        });
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : "Unable to assign work");
        setSavingTask(false);
        return;
      }
      if (!canNow("assign_task") || !canNow("assign_submit")) return;
      onSave({
        id: `pipe-${saved.id}`,
        styleNo: current?.styleNo,
        imageUrl: selectedAsset?.url,
        styleId,
        assetId,
        type,
        assignedTo,
        due,
        priority,
        instructions,
        output,
        status: "Not Started",
      });
    }
  };
  return (
    <Modal title="Assign Work" onClose={onClose}>
      <form onSubmit={submit}>
        {saveError && <p role="alert" className="px-6 pt-4 text-sm text-rose-500">{saveError}</p>}
        <div className="grid max-h-[70vh] gap-4 overflow-auto p-6 sm:grid-cols-2">
          <div>
            <label className={label}>Style</label>
            <CustomDropdown
              value={styleId}
              onChange={(value) => {
                setStyleId(value);
                setAssetId(
                  styles.find((s) => s.id === value)?.assets[0]?.id || "",
                );
              }}
              options={styles.map((s) => ({
                value: s.id,
                label: `${s.styleNo} · ${s.productName}`,
              }))}
            />
          </div>
          <div>
            {styleBrowser}
            <label className={label}>Asset</label>
            <CustomDropdown
              value={assetId}
              onChange={setAssetId}
              placeholder="Select an asset"
              options={(current?.assets || []).map((a) => ({
                value: a.id,
                label: effectiveAssetName(a, current?.styleNo),
              }))}
            />
          </div>
          <div>
            <label className={label}>Task Type</label>
            <CustomDropdown
              value={type}
              onChange={setType}
              options={[
                "Designer Work",
                "Campaign Image",
                "Edit Product Image",
                "Website Asset",
              ].map((x) => ({ value: x, label: x }))}
            />
          </div>
          <div>
            <label className={label}>Assign To</label>
            <CustomDropdown
              value={assignedTo}
              onChange={setAssignedTo}
              placeholder="Select a team member"
              options={assignees.map((person) => ({
                value: person,
                label: person,
                icon: (
                  <span className="grid h-5 w-5 place-items-center rounded-full bg-indigo-500/15 text-[9px] font-black text-indigo-400">
                    {person.slice(0, 1).toUpperCase()}
                  </span>
                ),
              }))}
            />
            <p className="mt-1.5 text-[10px] font-medium text-dark-text3">
              Team members are sourced from the saved assignee directory.
            </p>
          </div>
          <div>
            <label className={label}>Due Date</label>
            <input
              type="date"
              value={due}
              onChange={(e) => setDue(e.target.value)}
              className={field}
            />
          </div>
          <div>
            <label className={label}>Priority</label>
            <CustomDropdown
              value={priority}
              onChange={(value) => setPriority(value as Priority)}
              options={["Low", "Normal", "High", "Urgent"].map((x) => ({
                value: x,
                label: x,
                colorClass:
                  x === "Urgent"
                    ? "text-red-400"
                    : x === "High"
                      ? "text-amber-400"
                      : "",
              }))}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={label}>Instructions</label>
            <textarea
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              className={`${field} h-20 py-2`}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={label}>Required Output</label>
            <input
              value={output}
              onChange={(e) => setOutput(e.target.value)}
              placeholder="Example: JPG + PSD"
              className={field}
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-dark-border px-6 py-4">
          <button type="button" onClick={onClose} className="btn-secondary h-9">
            Cancel
          </button>
          <button disabled={!canUseFeature("assign_submit") || savingTask} className="btn-primary h-9">
            <UserPlus size={14} /> Assign Task
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface CanvaDesign {
  design_id: string;
  title: string;
  design_types: string[];
  thumbnail?: { url: string; width: number; height: number } | null;
  edit_url?: string | null;
  view_url?: string | null;
  created_at?: number | null;
  updated_at?: number | null;
  page_count?: number | null;
}

interface CanvaPlacementCreated {
  request_id: string;
  status: string;
  destination: { design_id: string; title: string; edit_url?: string | null };
  asset_count: number;
  claim_expires_at: string;
}

interface CanvaPlacementStatus {
  request_id: string;
  status: string;
  total: number;
  pending: number;
  inserting: number;
  placed: number;
  failed: number;
  ambiguous: number;
  skipped: number;
}

function CanvaWorkflowModal({
  styleBrowser,
  onSearchStyles,
  styles,
  selectedRows,
  onChangeSelectedRows,
  onClose,
  onNotice,
  canUseFeature = () => true,
}: {
  styleBrowser: React.ReactNode;
  onSearchStyles: (query: string) => Promise<void>;
  styles: Style[];
  selectedRows: Set<string>;
  onChangeSelectedRows: React.Dispatch<React.SetStateAction<Set<string>>>;
  onClose: () => void;
  onNotice: (message: string | ToastNotification) => void;
  canUseFeature?: StyleHubFeatureAccess;
}) {
  const canNow = useStyleHubFeatureAccess(canUseFeature);
  const allAssets = useMemo(() => {
    const list: { style: Style; asset: Asset }[] = [];
    for (const s of styles) {
      for (const a of s.assets) {
        list.push({ style: s, asset: a });
      }
    }
    return list;
  }, [styles]);

  const selectedAssetIds = useMemo(
    () => allAssets.filter(({ style, asset }) => selectedRows.has(`${style.id}:${asset.id}`)).map(({ asset }) => asset.id),
    [allAssets, selectedRows],
  );
  const [assetSearch, setAssetSearch] = useState("");
  const [assetDisplayPage, setAssetDisplayPage] = useState(1);
  useEffect(() => {
    setAssetDisplayPage(1);
    if (!assetSearch.trim()) return;
    const timer = window.setTimeout(() => { void onSearchStyles(assetSearch.trim()).catch(error => onNotice(error.message)); }, 250);
    return () => window.clearTimeout(timer);
  }, [assetSearch, onSearchStyles, onNotice]);

  const filteredAssets = useMemo(() => {
    const q = assetSearch.trim().toLowerCase();
    if (!q) return allAssets;
    return allAssets.filter(({ style, asset }) => matchesStyleHubAsset(style, asset, q));
  }, [allAssets, assetSearch]);

  const toggleAsset = (styleId: string, assetId: string) => {
    const rowKey = `${styleId}:${assetId}`;
    onChangeSelectedRows((prev) => {
      const next = new Set(prev);
      if (!next.delete(rowKey)) next.add(rowKey);
      return next;
    });
  };

  const selectAllFiltered = () => {
    onChangeSelectedRows((prev) => {
      const next = new Set(prev);
      filteredAssets.forEach(({ style, asset }) => next.add(`${style.id}:${asset.id}`));
      return next;
    });
  };

  const deselectAll = () => {
    onChangeSelectedRows(new Set());
  };

  // Canva designs
  const [designs, setDesigns] = useState<CanvaDesign[]>([]);
  const [loadingDesigns, setLoadingDesigns] = useState(true);
  const [designError, setDesignError] = useState<string | null>(null);
  const [selectedDesignId, setSelectedDesignId] = useState<string | null>(null);
  const [designSearch, setDesignSearch] = useState("");

  const loadDesigns = () => {
    setLoadingDesigns(true);
    setDesignError(null);
    styleHubRequest<{ items: CanvaDesign[]; continuation?: string }>("/api/v1/canva/designs")
      .then((data) => {
        const items = data.items || [];
        setDesigns(items);
        const firstWb = items.find((d) =>
          d.design_types.some((t) => t.toLowerCase().includes("whiteboard"))
        );
        if (firstWb && !selectedDesignId) {
          setSelectedDesignId(firstWb.design_id);
        } else if (items.length > 0 && !selectedDesignId) {
          setSelectedDesignId(items[0].design_id);
        }
      })
      .catch((err) => {
        setDesignError(err instanceof Error ? err.message : "Failed to load Canva designs");
      })
      .finally(() => {
        setLoadingDesigns(false);
      });
  };

  useEffect(() => {
    loadDesigns();
  }, []);

  const filteredDesigns = useMemo(() => {
    let list = designs;
    const q = designSearch.trim().toLowerCase();
    if (q) {
      list = list.filter((d) => d.title.toLowerCase().includes(q));
    }
    return [...list].sort((a, b) => {
      const aIsWb = a.design_types.some((t) => t.toLowerCase().includes("whiteboard")) ? 1 : 0;
      const bIsWb = b.design_types.some((t) => t.toLowerCase().includes("whiteboard")) ? 1 : 0;
      return bIsWb - aIsWb;
    });
  }, [designs, designSearch]);

  const [sending, setSending] = useState(false);
  const [placement, setPlacement] = useState<CanvaPlacementCreated | null>(null);
  const [placementStatus, setPlacementStatus] = useState<CanvaPlacementStatus | null>(null);

  useEffect(() => {
    if (!placement) return;
    const terminal = new Set(["completed", "completed_with_errors", "failed", "expired", "cancelled"]);
    let cancelled = false;
    const poll = async () => {
      try {
        const status = await styleHubRequest<CanvaPlacementStatus>(`/api/v1/canva/placement-requests/${encodeURIComponent(placement.request_id)}`);
        if (!cancelled) setPlacementStatus(status);
        return terminal.has(status.status);
      } catch { return false; }
    };
    void poll();
    const timer = window.setInterval(async () => { if (await poll()) window.clearInterval(timer); }, 2000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [placement]);

  const handleConfirmSend = async () => {
    if (!canNow("canva") || !canNow("canva_send") || selectedAssetIds.length === 0 || !selectedDesignId || sending) return;
    setSending(true);

    try {
      const res = await styleHubRequest<CanvaPlacementCreated>("/api/v1/canva/placement-requests", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ asset_ids: selectedAssetIds, destination_design_id: selectedDesignId }),
      });
      if (!canNow("canva") || !canNow("canva_send")) return;
      setPlacement(res);
      onNotice({ title: "Canva placement ready", detail: `${res.asset_count} asset${res.asset_count === 1 ? "" : "s"} sent to ${res.destination.title} and ready to place in Canva.`, type: "success" });
      // The global notice is the success UI and already dismisses after five
      // seconds, so do not leave the full workflow modal open behind it.
      onClose();
    } catch (err) {
      onNotice({
        title: "Canva request error",
        detail: err instanceof Error ? err.message : "Network error contacting Canva service",
        type: "error",
      });
    } finally {
      setSending(false);
    }
  };

  const selectedDesign = designs.find((d) => d.design_id === selectedDesignId);

  return (
    <PageOverlay><div
      className="theme-overlay fixed inset-0 z-[11000] flex items-center justify-center p-4 backdrop-blur-xs overflow-y-auto"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="relative flex w-full max-w-6xl xl:max-w-7xl flex-col max-h-[92vh] rounded-2xl border border-dark-border bg-dark-bg2 text-dark-text shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-dark-border px-6 py-4 bg-dark-bg2">
          <div className="flex items-center gap-3">
            <div>
              <h2 className="text-base font-bold text-dark-text">Send Assets to Canva</h2>
              <p className="text-xs text-dark-text3">
                Select StyleHub assets and a destination Canva Whiteboard.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={sending}
            className="grid h-8 w-8 place-items-center rounded-lg border border-dark-border text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text transition-all disabled:opacity-50 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 theme-scrollbar">
          {/* SECTION 1: Select StyleHub Assets */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-dark-text">
                  1. Select StyleHub Assets
                </span>
                <span className="rounded-full bg-cyan-500/10 border border-cyan-500/30 px-2.5 py-0.5 text-xs font-bold text-cyan-700 dark:text-cyan-300">
                  Selected: {selectedAssetIds.length} {selectedAssetIds.length === 1 ? "asset" : "assets"}
                </span>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={selectAllFiltered}
                  className="text-cyan-600 dark:text-cyan-400 hover:text-cyan-700 dark:hover:text-cyan-300 font-semibold hover:underline cursor-pointer"
                >
                  Select all ({filteredAssets.length})
                </button>
                <span className="text-dark-border2">|</span>
                <button
                  type="button"
                  onClick={deselectAll}
                  className="text-dark-text3 hover:text-dark-text font-semibold hover:underline cursor-pointer"
                >
                  Deselect all
                </button>
              </div>
            </div>

            {/* Asset Search */}
            <div className="relative">
              <Search size={14} className="absolute left-3 top-2.5 text-dark-text3" />
              <input
                type="text"
                value={assetSearch}
                onChange={(e) => setAssetSearch(e.target.value)}
                placeholder="Search assets by style #, product name, filename, or tag…"
                className="w-full rounded-xl border border-dark-border bg-dark-bg py-2 pl-9 pr-4 text-xs text-dark-text placeholder-dark-text3 focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 transition-colors"
              />
            </div>

            {styleBrowser}
            {filteredAssets.length > 48 && <div className="flex items-center gap-3 text-xs"><button disabled={assetDisplayPage === 1} onClick={() => setAssetDisplayPage(page => page - 1)}>Previous assets</button><span>Page {assetDisplayPage} of {Math.ceil(filteredAssets.length / 48)}</span><button disabled={assetDisplayPage * 48 >= filteredAssets.length} onClick={() => setAssetDisplayPage(page => page + 1)}>Next assets</button></div>}
            {/* Asset Grid */}
            <div className="max-h-64 overflow-y-auto rounded-xl border border-dark-border bg-dark-bg3/40 p-3 theme-scrollbar">
              {filteredAssets.length === 0 ? (
                <div className="py-8 text-center text-xs text-dark-text3">
                  {allAssets.length === 0
                    ? "No assets available in StyleHub."
                    : "No assets match your search."}
                </div>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-3">
                  {filteredAssets.slice((assetDisplayPage - 1) * 48, assetDisplayPage * 48).map(({ style, asset }) => {
                    const isSelected = selectedRows.has(`${style.id}:${asset.id}`);
                    return (
                      <div
                        key={asset.id}
                        onClick={() => toggleAsset(style.id, asset.id)}
                        className={`group relative flex flex-col overflow-hidden rounded-xl border cursor-pointer transition-all duration-150 ${
                          isSelected
                            ? "border-cyan-500 ring-2 ring-cyan-500/40 bg-cyan-500/10 shadow-sm"
                            : "border-dark-border bg-dark-bg2 hover:border-dark-border2 hover:shadow-xs"
                        }`}
                      >
                        <div className="relative aspect-square w-full overflow-hidden bg-dark-bg">
                          {asset.type === "image" ? (
                            <img
                              src={asset.thumbnailUrl || asset.url}
                              alt={effectiveAssetName(asset, style.styleNo)}
                              className="h-full w-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <StyleHubVideoThumbnail
                              src={asset.url}
                              alt={effectiveAssetName(asset, style.styleNo)}
                              className="block h-full w-full object-cover"
                            />
                          )}
                          <div
                            className={`absolute left-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-md border transition-all ${
                              isSelected
                                ? "border-cyan-500 bg-cyan-500 text-white shadow-xs"
                                : "border-dark-border bg-dark-bg2/90 text-transparent group-hover:border-cyan-500/60"
                            }`}
                          >
                            <Check size={12} className={isSelected ? "stroke-[3]" : ""} />
                          </div>
                        </div>
                        <div className="p-2 text-[11px] bg-dark-bg2">
                          <div className="truncate font-semibold text-dark-text" title={effectiveAssetName(asset, style.styleNo)}>
                            {effectiveAssetName(asset, style.styleNo)}
                          </div>
                          <div className="truncate text-dark-text3 text-[10px]">
                            {style.styleNo}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* SECTION 2: Select Canva Whiteboard */}
          <section className="space-y-3 pt-4 border-t border-dark-border">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-dark-text">
                  2. Select Canva Whiteboard
                </span>
                <p className="text-xs text-dark-text3">
                  Choose a destination Whiteboard in your Canva workspace.
                </p>
              </div>
              <button aria-busy={Boolean(loadingDesigns)}
                type="button"
                onClick={loadDesigns}
                disabled={loadingDesigns}
                className="flex items-center gap-1.5 text-xs font-semibold text-dark-text3 hover:text-dark-text transition-colors cursor-pointer"
                title="Refresh Canva designs"
              >
                <RefreshCw size={12} className={loadingDesigns ? " text-cyan-500" : ""} />
                <span>{(loadingDesigns) ? "Refreshing…" : "Refresh"}</span>
              </button>
            </div>

            {/* Design Search */}
            <div className="relative">
              <Search size={14} className="absolute left-3 top-2.5 text-dark-text3" />
              <input
                type="text"
                value={designSearch}
                onChange={(e) => setDesignSearch(e.target.value)}
                placeholder="Search Canva designs and Whiteboards by title…"
                className="w-full rounded-xl border border-dark-border bg-dark-bg py-2 pl-9 pr-4 text-xs text-dark-text placeholder-dark-text3 focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 transition-colors"
              />
            </div>

            {/* Canva Designs List */}
            {<PageLoadingBoundary loading={Boolean(loadingDesigns)} compact skeleton={<PageSkeleton name="Canva whiteboards" variant="detail" className="!min-h-0 !h-auto"><SkCardGrid count={4} columns={2} cardHeight={128} /></PageSkeleton>}>{(loadingDesigns) ? null : (designError ? (
              <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between">
                <span>{designError}</span>
                <button
                  type="button"
                  onClick={loadDesigns}
                  className="rounded-lg bg-rose-500/20 px-3 py-1 font-bold text-rose-800 dark:text-rose-200 hover:bg-rose-500/30"
                >
                  Retry
                </button>
              </div>
            ) : filteredDesigns.length === 0 ? (
              <div className="py-8 text-center text-xs text-dark-text3 rounded-xl border border-dark-border bg-dark-bg3/40">
                No Canva Whiteboards or designs found.
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto rounded-xl border border-dark-border bg-dark-bg3/40 p-3 theme-scrollbar">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                  {filteredDesigns.map((d) => {
                    const isSelected = selectedDesignId === d.design_id;
                    const isWhiteboard = d.design_types.some((t) =>
                      t.toLowerCase().includes("whiteboard")
                    );
                    return (
                      <div
                        key={d.design_id}
                        onClick={() => setSelectedDesignId(d.design_id)}
                        className={`flex items-start gap-3 p-2.5 rounded-xl border cursor-pointer transition-all duration-150 ${
                          isSelected
                            ? "border-cyan-500 bg-cyan-500/10 ring-2 ring-cyan-500/30 shadow-xs"
                            : "border-dark-border bg-dark-bg2 hover:border-dark-border2 hover:shadow-xs"
                        }`}
                      >
                        {/* Thumbnail */}
                        <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-dark-bg border border-dark-border">
                          {d.thumbnail?.url ? (
                            <img
                              src={d.thumbnail.url}
                              alt={d.title}
                              className="h-full w-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="grid h-full w-full place-items-center text-dark-text3">
                              <Images size={18} />
                            </div>
                          )}
                        </div>

                        {/* Info */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {isWhiteboard ? (
                              <span className="rounded-md bg-purple-500/15 border border-purple-500/30 px-1.5 py-0.5 text-[9px] font-bold text-purple-700 dark:text-purple-300">
                                Whiteboard
                              </span>
                            ) : (
                              <span className="rounded-md bg-dark-bg3 border border-dark-border px-1.5 py-0.5 text-[9px] font-semibold text-dark-text2 uppercase">
                                {d.design_types[0] || "Design"}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 truncate text-xs font-bold text-dark-text" title={d.title}>
                            {d.title}
                          </div>
                          <div className="mt-0.5 text-[10px] font-mono text-dark-text3 truncate">
                            ID: {d.design_id}
                          </div>
                        </div>

                        {/* Radio indicator */}
                        <div className="pt-0.5 pr-0.5">
                          <div
                            className={`h-4 w-4 rounded-full border grid place-items-center transition-all ${
                              isSelected
                                ? "border-cyan-500 bg-cyan-500 text-white"
                                : "border-dark-border2 bg-dark-bg"
                            }`}
                          >
                            {isSelected && <div className="h-1.5 w-1.5 rounded-full bg-white" />}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}</PageLoadingBoundary>}

            {/* Secure Canva Apps SDK placement */}
            <div className="flex items-start gap-2.5 rounded-xl border border-cyan-500/25 bg-cyan-500/10 p-3 text-xs text-cyan-900 dark:text-cyan-200 leading-relaxed">
              <Info size={16} className="shrink-0 text-cyan-600 dark:text-cyan-400 mt-0.5" />
              <div>
                <strong className="font-bold text-cyan-800 dark:text-cyan-300">Secure placement:</strong> Confirming creates a request for this Whiteboard. When the StyleHub Canva app is opened there, it securely discovers the request and inserts each image using the Canva Apps SDK.
                {selectedDesign?.edit_url && (
                  <a
                    href={selectedDesign.edit_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-flex items-center gap-1 font-bold text-cyan-700 dark:text-cyan-300 hover:text-cyan-800 dark:hover:text-cyan-200 hover:underline block"
                  >
                    Open "{selectedDesign.title}" in Canva <ExternalLink size={12} />
                  </a>
                )}
              </div>
            </div>
            {placement && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-dark-text2">
                <div className="font-bold text-emerald-700 dark:text-emerald-300">Placement request created</div>
                <p className="mt-1">{placement.asset_count} asset{placement.asset_count === 1 ? "" : "s"} sent to <strong>{placement.destination.title}</strong> and ready to place in Canva.</p>
                {placementStatus && <div className="mt-3 font-semibold">Status: {placementStatus.status.replaceAll("_", " ")} · {placementStatus.placed}/{placementStatus.total} placed · {placementStatus.failed + placementStatus.ambiguous} errors</div>}
              </div>
            )}
          </section>
        </div>

        {/* SECTION 3: Final Action Footer */}
        <div className="flex items-center justify-between border-t border-dark-border bg-dark-bg2 px-6 py-4">
          <div className="text-xs text-dark-text2">
            <span className="font-bold text-dark-text">
              {selectedAssetIds.length} {selectedAssetIds.length === 1 ? "asset" : "assets"}
            </span>{" "}
            selected
            {selectedDesign ? (
              <>
                {" "}→ destination: <span className="font-bold text-cyan-600 dark:text-cyan-400">{selectedDesign.title}</span>
              </>
            ) : (
              <span className="text-amber-600 dark:text-amber-400 font-medium"> · Select a destination Whiteboard</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={sending}
              className="rounded-xl border border-dark-border bg-dark-bg3 px-4 py-2 text-xs font-bold text-dark-text2 hover:bg-dark-bg hover:text-dark-text transition-colors disabled:opacity-50 cursor-pointer"
            >
              {placement ? "Close" : "Cancel"}
            </button>
            <button aria-busy={Boolean(sending)}
              type="button"
              onClick={handleConfirmSend}
              disabled={!canUseFeature("canva_send") || selectedAssetIds.length === 0 || !selectedDesignId || sending || Boolean(placement)}
              className="flex items-center gap-2 rounded-xl bg-cyan-500 px-5 py-2 text-xs font-bold text-white shadow-md shadow-cyan-500/20 transition-all hover:bg-cyan-400 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {sending ? (
                <>
                  <RefreshCw size={13} className=" text-white" />
                  <span>Sending to Canva…</span>
                </>
              ) : (
                <>
                  <span>{Boolean(sending) ? "Sending…" : "Confirm / Send"}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div></PageOverlay>
  );
}

function SavedTagPicker({
  tags,
  tagsReady = true,
  selected,
  onAdd,
  onCreate,
  onDeleteTag,
  onNotice,
  canEdit = true, canCreateTags = true, canDeleteTags = true,
}: {
  canEdit?: boolean;
  canCreateTags?: boolean;
  canDeleteTags?: boolean;
  tags: BackendTag[];
  /** False while the first tag-library response is still on the way. */
  tagsReady?: boolean;
  selected: string[];
  onAdd: (tag: string) => void;
  onCreate?: (tag: string) => void;
  /** Removes a tag from the saved library. Omit it and no bin is shown. */
  onDeleteTag?: (tag: BackendTag) => void;
  onNotice: (message: string) => void;
}) {
  const mountedRef = useRef(true);
  const pickerAccessRef = useRef({ canEdit, canCreateTags, canDeleteTags });
  pickerAccessRef.current = { canEdit, canCreateTags, canDeleteTags };
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useEffect(() => { if (!canEdit) { setOpen(false); setQuery(""); } }, [canEdit]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const value = query.trim();
  const [matches, setMatches] = useState<BackendTag[]>([]);
  useEffect(() => {
    if (!open || value.length < 1) { setMatches([]); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      void styleHubRequest<BackendTag[]>(`/tags?limit=30&query=${encodeURIComponent(value)}`)
        .then(data => { if (active) setMatches(data); })
        .catch(() => { if (active) setMatches([]); });
    }, 80);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, value]);
  const library = useMemo(() => {
    if (!matches.length) return tags;
    const seen = new Set(tags.map(tag => tag.name.toLowerCase()));
    return [...tags, ...matches.filter(tag => !seen.has(tag.name.toLowerCase()))];
  }, [tags, matches]);
  const ordered = useMemo(
    () => [...library].sort((a, b) => b.usageCount - a.usageCount || a.name.localeCompare(b.name)),
    [library],
  );
  const choices = useMemo(() => {
    const q = value.toLowerCase();
    const taken = new Set(selected.map(item => item.toLowerCase()));
    return ordered.filter(tag => !taken.has(tag.name.toLowerCase()) && tag.name.toLowerCase().includes(q));
  }, [ordered, selected, value]);
  const exact = library.find(
    (tag) => tag.name.toLowerCase() === value.toLowerCase(),
  );
  const frequent = choices.filter((tag) => tag.usageCount > 0);
  const other = choices.filter((tag) => tag.usageCount === 0);
  const commit = (tag: string) => {
    if (!mountedRef.current || !pickerAccessRef.current.canEdit) return;
    const clean = tag.trim();
    if (clean) onAdd(clean);
    setQuery("");
    setOpen(false);
  };
  const submitTyped = () => {
    if (!mountedRef.current || !pickerAccessRef.current.canEdit || !value) return;
    if (exact) {
      const alreadyAssigned = selected.some(
        (tag) => tag.toLowerCase() === exact.name.toLowerCase(),
      );
      onNotice(
        alreadyAssigned
          ? `“${exact.name}” is already assigned to this asset.`
          : `“${exact.name}” already exists. The saved tag was selected.`,
      );
      if (!alreadyAssigned) commit(exact.name);
      else {
        setQuery("");
        setOpen(false);
      }
      return;
    }
    if (!pickerAccessRef.current.canCreateTags) return;
    if (onCreate) onCreate(value);
    else
      /* Creating a tag from THIS asset's tag box means "tag this asset", not
         "add a word to the library and make me find it again". It used to do
         only the second half — saving the tag, then telling the user to go
         select it — so every new tag took two passes and looked like a failure
         the first time. The tag is saved AND applied in one step now. */
      void styleHubTagRequest<BackendTag>("/tags", {
        method: "POST",
        body: JSON.stringify({ name: value }),
      })
        .then((tag) => {
          if (!mountedRef.current || !pickerAccessRef.current.canEdit || !pickerAccessRef.current.canCreateTags) return;
          commit(tag.name);
          onNotice(`“${tag.name}” created and added.`);
          window.dispatchEvent(new Event("stylehubTagsChanged"));
        })
        .catch((error) =>
          onNotice(
            error instanceof Error ? error.message : "Unable to create tag",
          ),
        );
    setQuery("");
    setOpen(false);
  };
  /* A row is now two controls, not one: the name adds the tag, the bin removes
     it from the library. They are SIBLINGS rather than a button inside a button,
     which is invalid HTML and would have made the bin swallow the add. */
  const rows = (items: BackendTag[]) =>
    items.map((tag) => (
      <div
        key={tag.id}
        className="group/tag flex w-full items-center gap-1 rounded-lg pr-1 transition-colors duration-150 hover:bg-dark-bg3"
      >
        <button
          type="button"
          onClick={() => commit(tag.name)}
          className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-dark-text2 transition-colors duration-150 hover:text-dark-text"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full bg-indigo-400" />
            <span className="truncate">{tag.name}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <span className="text-[10px] font-medium text-dark-text3">
              {tag.usageCount} {tag.usageCount === 1 ? "use" : "uses"}
            </span>
            <Plus size={12} />
          </span>
        </button>
        <button
          type="button"
          disabled={!canEdit || !canDeleteTags || !onDeleteTag}
          title={`Delete “${tag.name}” from the tag library`}
          aria-label={`Delete tag ${tag.name}`}
          onClick={(event) => {
            event.stopPropagation();
            if (mountedRef.current && pickerAccessRef.current.canEdit && pickerAccessRef.current.canDeleteTags) onDeleteTag?.(tag);
          }}
          className="grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 opacity-0 transition-all duration-150 hover:bg-rose-500/10 hover:text-rose-600 focus:opacity-100 group-hover/tag:opacity-100 dark:hover:text-rose-400"
        >
          <Trash2 size={12} />
        </button>
      </div>
    ));
  return (
    <div ref={ref} className="relative flex-1 z-30">
      <div
        className={`flex h-10 items-center rounded-xl border bg-dark-bg/50 transition-all ${open ? "border-indigo-500 ring-1 ring-indigo-500/20" : "border-dark-border hover:border-indigo-500/50"}`}
      >
        <Tag size={14} className="ml-3 shrink-0 text-dark-text3" />
        <input
          disabled={!canEdit}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submitTyped();
            }
          }}
          placeholder="Search or create tag"
          className="min-w-0 flex-1 bg-transparent px-2 text-xs text-dark-text outline-none placeholder:text-dark-text3"
        />
        <ChevronRight
          size={14}
          className={`mr-3 text-dark-text3 transition-transform ${open ? "rotate-90" : ""}`}
        />
      </div>
      {open && canEdit && (
        <div className="absolute left-0 top-[calc(100%+6px)] z-[100] max-h-64 w-full overflow-y-auto rounded-xl border border-dark-border bg-dark-bg2 p-1.5 shadow-2xl text-dark-text">
          {frequent.length > 0 && (
            <>
              <div className="px-2.5 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">
                Frequently used
              </div>
              {rows(frequent)}
            </>
          )}
          {other.length > 0 && (
            <>
              <div className="mt-1 border-t border-dark-border px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">
                All saved tags
              </div>
              {rows(other)}
            </>
          )}
          {canCreateTags && value && !exact && (
            <button
              onClick={submitTyped}
              className="flex w-full items-center gap-2 border-t border-dark-border px-2.5 py-2 text-left text-xs font-medium text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/10"
            >
              <Plus size={13} /> Create “{value}”
            </button>
          )}
          {exact && (
            <div className="border-t border-dark-border px-2.5 py-2 text-[10px] font-semibold text-amber-500">
              “{exact.name}” already exists — select the saved tag above.
            </div>
          )}
          {!choices.length && !value && (
            <div className="px-3 py-4 text-center text-[11px] text-dark-text3">
              {tagsReady ? "All saved tags are already applied" : "Loading tags…"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type StyleHubOverviewWidgetId = "images" | "assetInfo" | "tags";
type ViewerTab = "overview" | "images" | "tags";
const VIEWER_TABS: { key: ViewerTab; label: string; Icon: typeof Layers }[] = [
  { key: "overview", label: "Overview", Icon: Layers },
  { key: "images", label: "Images", Icon: Images },
  { key: "tags", label: "Tags", Icon: Tag },
];
type StyleHubOverviewWidgetLayout = { id: StyleHubOverviewWidgetId; x: number; y: number; width: number; height: number };

const STYLEHUB_OVERVIEW_WIDGETS: Array<{
  id: StyleHubOverviewWidgetId;
  label: string;
  description: string;
  x: number;
  y: number;
  width: number;
  height: number;
}> = [
  { id: "images", label: "Images", description: "Asset preview and media selector", x: 0, y: 0, width: 620, height: 420 },
  { id: "assetInfo", label: "Product Name", description: "Product name, style, vendor, color, tags, and date", x: 640, y: 0, width: 540, height: 250 },
];

const OVERVIEW_HEADER_COLORS: Record<StyleHubOverviewWidgetId, string> = {
  images: "bg-sky-50 text-sky-800 dark:bg-sky-500/10 dark:text-sky-200",
  assetInfo: "bg-teal-50 text-teal-800 dark:bg-teal-500/10 dark:text-teal-200",
  tags: "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-200",
};

function StyleHubOverviewCanvas({
  storageKey,
  renderWidget,
  attachedTools,
  onToolDrop,
  canEdit = true,
  canViewWidget = () => true,
  assetInfoTitle = "Product Name",
}: {
  canEdit?: boolean;
  canViewWidget?: (id: StyleHubOverviewWidgetId) => boolean;
  assetInfoTitle?: string;
  storageKey: string;
  renderWidget: (id: StyleHubOverviewWidgetId) => React.ReactNode;
  attachedTools?: React.ReactNode;
  onToolDrop?: (widgetId: string) => void;
}) {
  const mountedRef = useRef(true);
  const editRef = useRef(canEdit);
  editRef.current = canEdit;
  const gestureCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; gestureCleanupRef.current?.(); }; }, []);
  const canChange = () => mountedRef.current && editRef.current;
  const [compact, setCompact] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draggedId, setDraggedId] = useState<StyleHubOverviewWidgetId | null>(null);
  const [layoutMode, setLayoutMode] = useState<BoardLayoutMode | null>(() => {
    const stored = localStorage.getItem(`${storageKey}.mode`);
    return stored === "studio" || stored === "balanced" || stored === "spotlight" || stored === "grid" ? stored : null;
  });
  const pickerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<StyleHubOverviewWidgetId, HTMLElement>>(new Map());
  const [layout, setLayout] = useState<StyleHubOverviewWidgetLayout[]>(() => {
    const defaults = STYLEHUB_OVERVIEW_WIDGETS.map(({ id, x, y, width, height }) => ({ id, x, y, width, height }));
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) || "null") as StyleHubOverviewWidgetLayout[] | null;
      if (!Array.isArray(stored)) return defaults;
      return stored.flatMap((item) => {
        const fallback = STYLEHUB_OVERVIEW_WIDGETS.find((widget) => widget.id === item.id);
        return fallback ? [{ ...item, x: Number.isFinite(item.x) ? item.x : fallback.x, y: Number.isFinite(item.y) ? item.y : fallback.y }] : [];
      });
    } catch {
      return defaults;
    }
  });

  useEffect(() => {
    if (canChange()) localStorage.setItem(storageKey, JSON.stringify(layout));
  }, [layout, storageKey, canEdit]);

  useEffect(() => {
    if (!canChange()) return;
    if (layoutMode) localStorage.setItem(`${storageKey}.mode`, layoutMode);
    else localStorage.removeItem(`${storageKey}.mode`);
  }, [layoutMode, storageKey, canEdit]);

  useEffect(() => {
    if (!pickerOpen) return;
    const close = (event: MouseEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) setPickerOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [pickerOpen]);

  const addWidget = (id: StyleHubOverviewWidgetId) => {
    if (!canChange()) return;
    const definition = STYLEHUB_OVERVIEW_WIDGETS.find((widget) => widget.id === id);
    if (!definition || layout.some((item) => item.id === id)) return;
    const y = layout.reduce((bottom, item) => Math.max(bottom, item.y + item.height), 0) + 20;
    setLayout((current) => [...current, { id, x: 0, y, width: definition.width, height: definition.height }]);
  };

  const toggleWidget = (id: StyleHubOverviewWidgetId) => {
    if (!canChange()) return;
    if (layout.some((item) => item.id === id)) setLayout((current) => current.filter((item) => item.id !== id));
    else addWidget(id);
  };

  const resetLayout = () => {
    if (!canChange()) return;
    setCompact(true);
    setLayoutMode(null);
    setLayout(STYLEHUB_OVERVIEW_WIDGETS.map(({ id, x, y, width, height }) => ({ id, x, y, width, height })));
  };

  const applyLayoutMode = (mode: BoardLayoutMode) => {
    if (!canChange()) return;
    setCompact(false);
    const containerWidth = canvasRef.current?.clientWidth || 1180;
    const measured = Object.fromEntries(layout.map((item) => [item.id, item.height]));
    const boxes = computeBoardLayout(mode, layout.map((item) => item.id), containerWidth, measured, new Set<string>(["images"]));
    setLayout((current) => current.map((item) => {
      const box = boxes.get(item.id);
      return box ? { ...item, x: box.x, y: box.y, width: box.w, height: box.h } : item;
    }));
    setLayoutMode(mode);
  };

  const settleLayout = (next: StyleHubOverviewWidgetLayout[], anchorId: StyleHubOverviewWidgetId) => {
    const moves = repelOverlaps(next.map((item) => ({ id: item.id, x: item.x, y: item.y, w: item.width, h: item.height })), anchorId);
    return next.map((item) => {
      const moved = moves.get(item.id);
      return moved ? { ...item, x: moved.x, y: moved.y } : item;
    });
  };

  const paintLayout = (next: StyleHubOverviewWidgetLayout[]) => {
    next.forEach((item) => {
      const element = cardRefs.current.get(item.id);
      if (!element) return;
      element.style.left = `${item.x}px`;
      element.style.top = `${item.y}px`;
      element.style.width = `${item.width}px`;
      element.style.height = `${item.height}px`;
    });
    if (canvasRef.current) canvasRef.current.style.height = `${Math.max(520, ...next.map((item) => item.y + item.height + 28))}px`;
  };

  const startPointerInteraction = (event: React.PointerEvent, id: StyleHubOverviewWidgetId, mode: "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw") => {
    if (!canChange() || !canViewWidget(id) || event.button !== 0) return;
    gestureCleanupRef.current?.();
    event.preventDefault();
    event.stopPropagation();
    setLayoutMode(null);
    setDraggedId(id);
    const start = layout.map((item) => ({ ...item }));
    const anchor = start.find((item) => item.id === id);
    if (!anchor) return;
    let latest = start;
    const startX = event.clientX;
    const startY = event.clientY;
    const move = (pointerEvent: PointerEvent) => {
      if (!canChange()) { gestureCleanupRef.current?.(); return; }
      const dx = pointerEvent.clientX - startX;
      const dy = pointerEvent.clientY - startY;
      const canvasWidth = canvasRef.current?.clientWidth || 1200;
      const changed = start.map((item) => {
        if (item.id !== id) return { ...item };
        if (mode === "move") return { ...item, x: Math.max(0, Math.min(canvasWidth - Math.min(item.width, canvasWidth), anchor.x + dx)), y: Math.max(0, anchor.y + dy) };
        const west = mode.includes("w");
        const east = mode.includes("e");
        const north = mode.includes("n");
        const south = mode.includes("s");
        const width = west ? Math.max(260, anchor.width - dx) : east ? Math.max(260, anchor.width + dx) : anchor.width;
        const height = north ? Math.max(120, anchor.height - dy) : south ? Math.max(120, anchor.height + dy) : anchor.height;
        const x = west ? Math.max(0, anchor.x + anchor.width - width) : anchor.x;
        const y = north ? Math.max(0, anchor.y + anchor.height - height) : anchor.y;
        return { ...item, x, y, width: Math.max(260, Math.min(width, Math.max(260, canvasWidth - x))), height };
      });
      latest = settleLayout(changed, id);
      paintLayout(latest);
    };
    const cancel = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      paintLayout(start);
      if (mountedRef.current) setDraggedId(null);
      gestureCleanupRef.current = null;
    };
    const finish = () => {
      if (!canChange()) { cancel(); return; }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      setLayout(latest);
      setDraggedId(null);
      gestureCleanupRef.current = null;
    };
    gestureCleanupRef.current = cancel;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
  };

  const visibleLayout = layout.filter(item => item.id !== "tags" && canViewWidget(item.id));
  const visibleWidgetKey = STYLEHUB_OVERVIEW_WIDGETS.filter(item => canViewWidget(item.id)).map(item => item.id).join("|");
  useEffect(() => { gestureCleanupRef.current?.(); if (!canEdit) setPickerOpen(false); }, [canEdit, visibleWidgetKey]);
  const canvasHeight = Math.max(520, ...visibleLayout.map((item) => item.y + item.height + 28));

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl"
      onDragOver={(event) => {
        if (!canChange() || !isWidgetDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        if (!canChange() || !isWidgetDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const widgetId = event.dataTransfer.getData("widgetId") || event.dataTransfer.getData("text/plain");
        if (widgetId) onToolDrop?.(widgetId);
      }}
    >
      <div className="mb-3 flex shrink-0 items-center justify-between gap-3 border-b border-dark-border pb-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-dark-text">Overview</h2>
        </div>
        <div className="min-w-0 flex-1" />
        <div ref={pickerRef} className="relative flex shrink-0 items-center gap-2">
          <button disabled={!canEdit} type="button" onClick={resetLayout} className="grid h-8 w-8 cursor-pointer place-items-center rounded-md border border-dark-border text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text" title="Reset overview layout" aria-label="Reset overview layout">
            <RefreshCw size={13} />
          </button>
          <button disabled={!canEdit} type="button" onClick={() => setPickerOpen((open) => !open)} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-dark-accent px-3 text-xs font-medium text-white transition-colors duration-150 hover:opacity-90">
            <Plus size={13} /> Add Component
          </button>
          {pickerOpen && canEdit && (
            <div className="absolute right-0 top-10 z-50 w-72 overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-2 shadow-2xl">
              {STYLEHUB_OVERVIEW_WIDGETS.filter(widget => canViewWidget(widget.id)).map((widget) => {
                const added = layout.some((item) => item.id === widget.id);
                return (
                  <button key={widget.id} type="button" onClick={() => toggleWidget(widget.id)} className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-white/10 ${added ? "bg-indigo-500/10" : ""}`}>
                    <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${added ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"}`}>{added ? <Check size={13} /> : <Plus size={13} />}</span>
                    <span className="min-w-0 flex-1"><span className="block text-xs font-medium text-dark-text">{widget.label}</span><span className="block truncate text-[10px] text-dark-text3">{widget.description}</span></span>
                    <span className="text-[10px] font-medium text-dark-text3">{added ? "Remove" : "Add"}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto pr-1 theme-scrollbar">
        {attachedTools && (
          <div className="mb-4 min-w-[760px] border-b border-dark-border pb-2">
            {attachedTools}
          </div>
        )}
        {compact && visibleLayout.length ? (
          <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.8fr)]">
            {(["images", "assetInfo"] as const).filter(id => visibleLayout.some(item => item.id === id)).map(id => (
              <section key={id} className={`flex min-w-0 flex-col overflow-hidden rounded-lg border border-dark-border bg-dark-bg2 ${id === "images" ? "lg:row-span-2" : ""}`}>
                <header className={`flex h-11 shrink-0 items-center gap-2.5 border-b border-dark-border px-4 text-xs font-semibold ${OVERVIEW_HEADER_COLORS[id]}`}>
                  {id === "images" ? <Images size={14} /> : <Info size={14} />}
                  {id === "assetInfo" ? assetInfoTitle : STYLEHUB_OVERVIEW_WIDGETS.find(widget => widget.id === id)?.label}
                </header>
                <div className={`min-h-0 min-w-0 p-4 ${id === "images" ? "h-[480px]" : ""}`}>{renderWidget(id)}</div>
              </section>
            ))}
          </div>
        ) : visibleLayout.length ? (
          <div ref={canvasRef} className="relative min-w-[760px]" style={{ height: canvasHeight }}>
            {visibleLayout.map((item) => {
              const definition = STYLEHUB_OVERVIEW_WIDGETS.find((widget) => widget.id === item.id)!;
              return (
                <section
                  key={item.id}
                  ref={(element) => { if (element) cardRefs.current.set(item.id, element); else cardRefs.current.delete(item.id); }}
                  className={`absolute flex flex-col overflow-hidden rounded-xl border bg-dark-bg2 transition-[border-color,box-shadow] duration-150 ${draggedId === item.id ? "z-20 border-indigo-400 shadow-xl shadow-indigo-500/10" : "z-10 border-dark-border shadow-[0_1px_2px_rgba(15,23,42,0.06),0_8px_24px_-12px_rgba(15,23,42,0.18)]"}`}
                  style={{ left: item.x, top: item.y, width: item.width, height: item.height, minWidth: 260, minHeight: 120 }}
                >
                  <header
                    onPointerDown={(event) => startPointerInteraction(event, item.id, "move")}
                    className={`group/card flex h-10 shrink-0 cursor-grab items-center gap-2 border-b border-dark-border px-3.5 active:cursor-grabbing ${OVERVIEW_HEADER_COLORS[item.id]}`}
                  >
                    <MoreVertical size={13} className="text-dark-text3/60" />
                    <span className="min-w-0 truncate text-xs font-semibold">{item.id === "assetInfo" ? assetInfoTitle : definition.label}</span>
                    <button disabled={!canEdit} type="button" onPointerDown={(event) => event.stopPropagation()} onClick={() => { if (canChange()) setLayout((current) => current.filter((widget) => widget.id !== item.id)); }} className="ml-auto grid h-6 w-6 cursor-pointer place-items-center rounded-md text-dark-text3 opacity-60 transition duration-150 hover:bg-rose-500/10 hover:text-rose-500 hover:opacity-100 group-hover/card:opacity-100" title={`Remove ${definition.label}`}>
                      <X size={12} />
                    </button>
                  </header>
                  <div className="min-h-0 min-w-0 flex-1 overflow-auto p-3.5 theme-scrollbar">{renderWidget(item.id)}</div>
                  <button disabled={!canEdit} type="button" onPointerDown={(event) => startPointerInteraction(event, item.id, "n")} className="absolute left-4 right-4 top-0 h-2 cursor-n-resize" aria-label={`Resize ${definition.label} from top`} />
                  <button disabled={!canEdit} type="button" onPointerDown={(event) => startPointerInteraction(event, item.id, "s")} className="absolute bottom-0 left-4 right-4 h-2 cursor-s-resize" aria-label={`Resize ${definition.label} from bottom`} />
                  <button disabled={!canEdit} type="button" onPointerDown={(event) => startPointerInteraction(event, item.id, "w")} className="absolute bottom-4 left-0 top-4 w-2 cursor-w-resize" aria-label={`Resize ${definition.label} from left`} />
                  <button disabled={!canEdit} type="button" onPointerDown={(event) => startPointerInteraction(event, item.id, "e")} className="absolute bottom-4 right-0 top-4 w-2 cursor-e-resize" aria-label={`Resize ${definition.label} from right`} />
                  <button disabled={!canEdit} type="button" onPointerDown={(event) => startPointerInteraction(event, item.id, "nw")} className="absolute left-0 top-0 h-4 w-4 cursor-nw-resize" aria-label={`Resize ${definition.label} from top left`} />
                  <button disabled={!canEdit} type="button" onPointerDown={(event) => startPointerInteraction(event, item.id, "ne")} className="absolute right-0 top-0 h-4 w-4 cursor-ne-resize" aria-label={`Resize ${definition.label} from top right`} />
                  <button disabled={!canEdit} type="button" onPointerDown={(event) => startPointerInteraction(event, item.id, "sw")} className="absolute bottom-0 left-0 h-4 w-4 cursor-sw-resize" aria-label={`Resize ${definition.label} from bottom left`} />
                  <button disabled={!canEdit} type="button" onPointerDown={(event) => startPointerInteraction(event, item.id, "se")} className="absolute bottom-0 right-0 h-4 w-4 cursor-se-resize rounded-br-xl border-b-2 border-r-2 border-transparent transition-colors hover:border-indigo-400" aria-label={`Resize ${definition.label} from bottom right`} />
                </section>
              );
            })}
          </div>
        ) : (
          <button disabled={!canEdit} type="button" onClick={() => setPickerOpen(true)} className="grid min-h-[260px] w-full place-items-center rounded-xl border border-dashed border-dark-border text-xs font-medium text-dark-text3 hover:border-indigo-400 hover:text-indigo-500">
            Add a component to build your Overview
          </button>
        )}
      </div>
    </div>
  );
}

function AssetViewer({
  user,
  viewer,
  styles,
  savedTags,
  onNotice,
  onClose,
  onSelect,
  onSaveTags,
  onDelete,
  onDownload,
  onMediaEdited,
  onUpdateAssetField,
  onCustomValue,
  panelOpen,
  panelWidth,
  panelData,
  canUseFeature = () => true,
}: {
  canUseFeature?: (name: string) => boolean;
  user: User | null;
  viewer: { styleId: string; assetId: string };
  styles: Style[];
  tasks: Task[];
  savedTags: BackendTag[];
  onDeleteTag: (tag: BackendTag) => void;
  assignees: string[];
  onUpdateTask: (task: Task, updates: Partial<Task>) => void;
  onNotice: (message: string | ToastNotification) => void;
  onClose: () => void;
  onSelect: (id: string) => void;
  onSaveTags: (styleId: string, asset: Asset, tags: string[]) => Promise<void>;
  onAssign: (t: { styleId: string; assetId?: string }) => void;
  onDelete: (asset: Asset) => Promise<void>;
  onDownload: (asset: Asset) => Promise<void>;
  onMediaEdited: (styleId: string, asset: Asset) => void;
  onUpdateAssetField: (styleId: string, asset: Asset, field: AssetField, value: string) => Promise<void>;
  onCustomValue?: (asset: Asset, column: StyleHubCustomColumn, value: string) => Promise<void>;
  panelOpen: boolean;
  panelWidth: number;
  panelData: PanelData;
}) {
  const mountedRef = useRef(true);
  const permissionRef = useRef(canUseFeature);
  permissionRef.current = canUseFeature;
  const viewerScopeRef = useRef(viewer.styleId);
  viewerScopeRef.current = viewer.styleId;
  const allowed = (name: string) => mountedRef.current && viewerScopeRef.current === viewer.styleId && permissionRef.current("viewer") && permissionRef.current(name);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const canArrange = canUseFeature("viewer_arrange");
  const canViewTools = canUseFeature("viewer_tools");
  const visibleTabs = VIEWER_TABS.filter(tab => canUseFeature("viewer_" + tab.key));
  const visibleTabsKey = visibleTabs.map(tab => tab.key).join("|");
  const canViewWidget = (id: StyleHubOverviewWidgetId) => id === "assetInfo" || canUseFeature("viewer_" + id);
  const style = styles.find((s) => s.id === viewer.styleId);
  const asset = style?.assets.find((a) => a.id === viewer.assetId);
  const index = style?.assets.findIndex((a) => a.id === viewer.assetId) ?? 0;
  const [freshMediaSource, setFreshMediaSource] = useState<{ assetId: string; url: string } | null>(null);
  useEffect(() => {
    if (!asset || !permissionRef.current("viewer")) {
      setFreshMediaSource(null);
      return;
    }
    let cancelled = false;
    const assetId = asset.id;
    setFreshMediaSource(null);
    void styleHubRequest<{ url: string }>(`/assets/${encodeURIComponent(assetId)}/preview`, { cacheMs: 0 })
      .then(({ url }) => {
        if (!cancelled && mountedRef.current && permissionRef.current("viewer")) {
          setFreshMediaSource({ assetId, url });
        }
      })
      .catch((error) => {
        if (!cancelled && mountedRef.current) {
          onNotice(error instanceof Error ? error.message : "Unable to load the media preview");
        }
      });
    return () => { cancelled = true; };
  }, [asset?.id, asset?.url]);
  const [activeTab, setActiveTab] = useState<ViewerTab | null>("overview");
  useStyleHubImageNeighbors(style?.assets || [], index, canUseFeature("viewer_images") && (activeTab === "overview" || activeTab === "images"));
  const attachedTools = useAttachedWidgets("stylehub.overview.tools", canArrange && canViewTools, canViewTools);
  useEffect(() => {
    if (!visibleTabs.some(tab => tab.key === activeTab)) setActiveTab(visibleTabs[0]?.key ?? null);
  }, [visibleTabsKey, activeTab]);
  const activeTabAllowed = activeTab !== null && visibleTabs.some(tab => tab.key === activeTab);
  const activeToolSlot = `stylehub_${style?.id || viewer.styleId}_${activeTab}`;
  const activeTabLabel = VIEWER_TABS.find((tab) => tab.key === activeTab)?.label ?? "";
  const [isZoomed, setIsZoomed] = useState(false);
  const [zoomPos, setZoomPos] = useState({ x: 50, y: 50 });
  const [isHovered, setIsHovered] = useState(false);
  const [mediaEditorOpen, setMediaEditorOpen] = useState(false);
  const mediaContainerRef = useRef<HTMLDivElement>(null);
  const dialog = useResizableDialog(true, "tdo.stylehub.viewer.dialogSize.v1");

  /* Same contract as the W List popup: while the viewer is open the department
     rail folds to its icon strip (still clickable) and Layout hides its own
     scroller; the rail returns to however the user had it on close. */
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("tdo:dialog-open"));
    return () => { window.dispatchEvent(new CustomEvent("tdo:dialog-close")); };
  }, []);

  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>(() =>
    asset ? [asset.id] : []
  );
  const [canvaDropdownOpen, setCanvaDropdownOpen] = useState(false);
  const [canvaDesigns, setCanvaDesigns] = useState<CanvaDesign[]>([]);
  const [canvaDesignId, setCanvaDesignId] = useState<string | null>(null);
  const [canvaLoading, setCanvaLoading] = useState(false);
  const [canvaSending, setCanvaSending] = useState(false);
  const [canvaError, setCanvaError] = useState<string | null>(null);
  const [canvaPlacement, setCanvaPlacement] = useState<CanvaPlacementCreated | null>(null);
  const [canvaPlacementStatus, setCanvaPlacementStatus] = useState<CanvaPlacementStatus | null>(null);

  // Keep selection valid when active asset changes if nothing is selected
  useEffect(() => {
    if (asset && selectedAssetIds.length === 0) {
      setSelectedAssetIds([asset.id]);
    }
  }, [asset?.id]);

  const toggleAssetSelect = (id: string) => {
    if (!allowed("viewer_canva")) return;
    setSelectedAssetIds((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : [...prev, id]
    );
  };



  const openCanvaDropdown = async () => {
    if (!allowed("viewer_canva") || !selectedAssetIds.length) return;
    setCanvaDropdownOpen(true);
    setCanvaPlacement(null);
    setCanvaPlacementStatus(null);
    if (canvaDesigns.length) return;
    setCanvaLoading(true);
    setCanvaError(null);
    try {
      const response = await styleHubRequest<{ items: CanvaDesign[] }>("/api/v1/canva/designs");
      if (!allowed("viewer_canva")) return;
      const whiteboards = (response.items || []).filter((design) =>
        design.design_types.some((type) => type.toLowerCase().includes("whiteboard"))
      );
      setCanvaDesigns(whiteboards);
      setCanvaDesignId((current) => current || whiteboards[0]?.design_id || null);
    } catch (error) {
      if (!allowed("viewer_canva")) return;
      setCanvaError(error instanceof Error ? error.message : "Unable to load Canva Whiteboards");
    } finally {
      if (allowed("viewer_canva")) setCanvaLoading(false);
    }
  };

  const sendToSelectedWhiteboard = async () => {
    if (!allowed("viewer_canva") || !allowed("canva_send") || !canvaDesignId || !selectedAssetIds.length || canvaSending) return;
    setCanvaSending(true);
    setCanvaError(null);
    try {
      const response = await styleHubRequest<CanvaPlacementCreated>("/api/v1/canva/placement-requests", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ asset_ids: selectedAssetIds, destination_design_id: canvaDesignId }),
      });
      if (!allowed("viewer_canva") || !allowed("canva_send")) return;
      setCanvaPlacement(response);
      onNotice({
        title: "Canva placement ready",
        detail: `${response.asset_count} asset${response.asset_count === 1 ? "" : "s"} sent to ${response.destination.title} and ready to place in Canva.`,
        type: "success",
      });
      // Collapse the large picker as soon as the request succeeds. The
      // compact global notice remains visible for five seconds.
      setCanvaDropdownOpen(false);
    } catch (error) {
      if (!allowed("viewer_canva") || !allowed("canva_send")) return;
      setCanvaError(error instanceof Error ? error.message : "Unable to create Canva placement request");
    } finally {
      if (mountedRef.current) setCanvaSending(false);
    }
  };

  useEffect(() => {
    if (!canvaPlacement || !canUseFeature("viewer_canva")) return;
    const terminal = new Set(["completed", "completed_with_errors", "failed", "expired", "cancelled"]);
    let cancelled = false;
    const poll = async () => {
      try {
        if (cancelled || !allowed("viewer_canva")) return true;
        const status = await styleHubRequest<CanvaPlacementStatus>(`/api/v1/canva/placement-requests/${encodeURIComponent(canvaPlacement.request_id)}`);
        if (!cancelled && allowed("viewer_canva")) setCanvaPlacementStatus(status);
        return terminal.has(status.status);
      } catch {
        return false;
      }
    };
    void poll();
    const timer = window.setInterval(async () => { if (await poll()) window.clearInterval(timer); }, 2000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [canvaPlacement, canUseFeature("viewer_canva"), viewer.styleId]);

  useEffect(() => {
    if (!canUseFeature("viewer_image") || !canUseFeature("viewer_images") || !activeTabAllowed) { setIsZoomed(false); setIsHovered(false); }
    if (!canUseFeature("viewer_canva") || !activeTabAllowed) {
      setCanvaDropdownOpen(false); setCanvaPlacement(null); setCanvaPlacementStatus(null); setCanvaError(null); setCanvaLoading(false);
    }
  }, [canUseFeature("viewer_image"), canUseFeature("viewer_images"), canUseFeature("edit_style"), canUseFeature("save_style"), canUseFeature("viewer_tags"), canUseFeature("viewer_canva"), activeTabAllowed]);
  useEffect(() => { setCanvaDropdownOpen(false); setCanvaPlacement(null); setCanvaDesigns([]); setIsZoomed(false); }, [viewer.styleId]);
  useEffect(() => { setMediaEditorOpen(false); }, [asset?.id]);

  /* Every hook above runs on every render; only now is it safe to stop when the
     asset has gone (deleted or re-synced while the viewer was open). */
  if (!style || !asset) return null;

  const move = (delta: number) =>
    onSelect(
      style.assets[(index + delta + style.assets.length) % style.assets.length]
        .id,
    );

  const ext = asset.fileName.split(".").pop()?.toUpperCase() || (asset.type === "video" ? "MP4" : "JPG");
  const mediaInfoText = [asset.byteSize ? formatBytes(asset.byteSize) : null, ext].filter(Boolean).join(" • ");
  const freshMediaUrl = freshMediaSource?.assetId === asset.id ? freshMediaSource.url : "";
  const imageMediaUrl = freshMediaUrl || asset.thumbnailUrl || asset.url;
  const loadingVideo = <span role="status" aria-live="polite" className="grid h-full w-full place-items-center text-sm text-dark-text3">Loading video…</span>;

  const renderOverviewWidget = (widgetId: StyleHubOverviewWidgetId) => {
    if (!canViewWidget(widgetId)) return null;
    if (widgetId === "images") return (
      <div className="flex h-full min-h-0 flex-col gap-2">
        <div className="relative flex h-[clamp(240px,40vh,430px)] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-dark-bg3/60">
          {asset.type === "image" ? <StyleHubImage src={imageMediaUrl} thumbnailSrc={asset.thumbnailUrl} alt={effectiveAssetName(asset, style.styleNo)} onClick={() => { if (allowed("viewer_image") && allowed("viewer_images")) setIsZoomed(true); }} className="absolute inset-0 h-full w-full cursor-pointer object-contain" /> : freshMediaUrl ? <StyleHubVideo src={freshMediaUrl} active={activeTab === "overview"} className="absolute inset-0 h-full w-full object-contain" /> : loadingVideo}
          <button type="button" disabled={!canUseFeature("download")} onClick={() => { if (allowed("download")) void onDownload(asset); }} className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-lg bg-black/70 text-white hover:bg-indigo-600" title="Download asset"><Download size={14} /></button>
        </div>
      </div>
    );
    if (widgetId === "assetInfo") return (
      <EditableAssetFields key={asset.id} asset={asset} styleId={style.id} styleNumber={style.styleNo}
        vendor={visibleStyleHubVendor(asset.vendor || style.vendor)}
        colors={style.colors}
        tagField={canUseFeature("viewer_tags") ? <div className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 py-1.5">
          {asset.tags.length ? asset.tags.map(tag => <span key={tag} className="inline-flex max-w-full rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300"><span className="truncate">{tag}</span></span>) : <span className="text-[11px] text-dark-text3">No tags selected</span>}
        </div> : undefined}
        canEditFields={canUseFeature("edit_asset_fields")} canEditVendor={canUseFeature("edit_vendor")}
        onSave={(field, value) => onUpdateAssetField(style.id, asset, field, value)}
        onCustomValue={onCustomValue} />
    );
    if (widgetId === "tags") return (
      <StyleHubTagTopics
        canApplyTags={canUseFeature("asset_tags")}
        canManageTopics={canUseFeature("edit_tag_topics")}
        canCreateTags={canUseFeature("manage_tags")}
        key={asset.id}
        selected={asset.tags}
        onSave={async tags => { if (allowed("asset_tags") && allowed("viewer_tags")) await onSaveTags(style.id, asset, tags); }}
        onNotice={onNotice}
      />
    );
    return null;
  };

  return (
    <PageOverlay><div
      className="tdo-dialog-scrim fixed inset-y-0 z-[91] flex items-center justify-center overflow-hidden p-2 backdrop-blur-lg backdrop-saturate-150 transition-[left,right] duration-200 ease-out sm:p-3"
      style={{ left: "var(--tdo-sidebar-w, 60px)", right: panelOpen ? panelWidth : 48 }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      {/* The tool-removal dialog. Rendered once per page; it portals to the body, so it is unaffected by where it sits in the tree. */}
      {canArrange && canViewTools && attachedTools.removalDialog}
      <div
        ref={dialog.ref}
        role="dialog"
        aria-modal="true"
        className={`tdo-dialog-panel relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 text-dark-text shadow-[0_30px_90px_rgba(15,23,42,0.28)] ${dialog.resizing ? "" : "transition-[width,height] duration-150 ease-out"}`}
        style={{ width: dialog.size.w, height: dialog.size.h, maxWidth: "100%", maxHeight: "100%" }}
        onDragOver={(event) => {
          if (!allowed("viewer_arrange") || !allowed("viewer_tools") || !activeTabAllowed || activeTab === "overview" || !isWidgetDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = event.dataTransfer.types.some((type) => type.toLowerCase() === "fromslot") ? "move" : "copy";
        }}
        onDrop={(event) => {
          if (!allowed("viewer_arrange") || !allowed("viewer_tools") || !activeTabAllowed || activeTab === "overview" || !isWidgetDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          const widgetId = event.dataTransfer.getData("widgetId") || event.dataTransfer.getData("text/plain");
          if (!widgetId) return;
          const fromSlot = event.dataTransfer.getData("fromSlot");
          if (fromSlot && fromSlot !== activeToolSlot) attachedTools.moveToSlot(fromSlot, activeToolSlot, widgetId);
          else if (!fromSlot) attachedTools.attach(activeToolSlot, widgetId);
        }}
      >
        {RESIZE_HANDLES.map((handle) => <div key={handle.dir} onPointerDown={(event) => dialog.start(event, handle.dir)} className={`absolute z-50 ${handle.className}`} style={{ touchAction: "none" }} aria-hidden="true" />)}
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-dark-border bg-dark-bg2 px-4 sm:px-5">
          <div role="tablist" aria-label="Asset sections" className="flex min-w-0 items-center gap-1 rounded-md border border-dark-border bg-dark-bg p-1">
            {visibleTabs.map(({ key, label, Icon }, tabIndex) => {
              const selected = activeTab === key;
              return (
                <button
                  key={key}
                  id={`stylehub-tab-${key}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveTab(key)}
                  onKeyDown={(event) => {
                    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                    if (!step) return;
                    event.preventDefault();
                    const next = visibleTabs[(tabIndex + step + visibleTabs.length) % visibleTabs.length]?.key;
                    if (!next) return;
                    setActiveTab(next);
                    document.getElementById(`stylehub-tab-${next}`)?.focus();
                  }}
                  className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${
                    selected ? "bg-dark-bg2 text-dark-text shadow-sm ring-1 ring-dark-border" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"
                  }`}
                >
                  <Icon size={14} className={selected ? "text-indigo-600 dark:text-indigo-300" : ""} />
                  {label}
                </button>
              );
            })}
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="hidden min-w-0 truncate text-xs text-dark-text3 md:block" title={effectiveAssetName(asset, style.styleNo)}>
              <span className="font-medium text-dark-text">{effectiveAssetName(asset, style.styleNo)}</span>
            </span>
            {dialog.customized && (
              <button type="button" onClick={dialog.reset} title="Reset popup size" aria-label="Reset popup size" className="grid h-8 w-8 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text">
                <RotateCcw size={15} />
              </button>
            )}
            <button type="button" onClick={onClose} aria-label="Close" className="grid h-8 w-8 cursor-pointer place-items-center rounded-md border border-dark-border text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text">
              <X size={16} />
            </button>
          </div>
        </header>

        {activeTabAllowed && activeTab !== "overview" && canViewTools && (
          <div className="shrink-0 overflow-y-auto border-b border-dark-border px-4 theme-scrollbar">
            <AttachedWidgetSlot
              canEdit={canArrange && canViewTools}
              slotKey={activeToolSlot}
              label={`to Style Hub ${activeTabLabel}`}
              data={panelData}
              attached={attachedTools.attached}
              settings={attachedTools.settings}
              onAttach={attachedTools.attach}
              onRemove={attachedTools.requestRemove}
              onSettings={attachedTools.patchSettings}
              onMoveToSlot={attachedTools.moveToSlot}
            />
          </div>
        )}

        {!activeTabAllowed && <div className="p-5 text-sm text-dark-text3">No permitted asset section.</div>}
        {/* Body */}
        <div className={`flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3.5 sm:p-4 lg:gap-5 lg:p-4 theme-scrollbar ${activeTab === "tags" ? "lg:grid lg:grid-cols-[minmax(360px,52.5%)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:overflow-y-auto lg:pr-1" : "lg:flex-row lg:overflow-hidden"}`}>
          {activeTabAllowed && activeTab === "overview" && (
            <>
              <StyleHubOverviewCanvas
                canEdit={canArrange}
                canViewWidget={canViewWidget}
                assetInfoTitle={effectiveAssetName(asset, style.styleNo)}
                storageKey={`stylehub.overview.layout.${user?.email || user?.name || "default"}`}
                renderWidget={renderOverviewWidget}
                attachedTools={style && canViewTools ? (
                  <AttachedWidgetSlot
              canEdit={canArrange && canViewTools}
                    slotKey={`stylehub_${style.id}_overview`}
                    label="to Style Hub Overview"
                    data={panelData}
                    attached={attachedTools.attached}
                    settings={attachedTools.settings}
                    onAttach={attachedTools.attach}
                    onRemove={attachedTools.requestRemove}
                    onSettings={attachedTools.patchSettings}
                    onMoveToSlot={attachedTools.moveToSlot}
                  />
                ) : null}
                onToolDrop={style && canViewTools ? (widgetId) => { if (allowed("viewer_arrange") && allowed("viewer_tools")) attachedTools.attach(`stylehub_${style.id}_overview`, widgetId); } : undefined}
              />
            </>
          )}

          {/* Left Column: Media Display & Thumbnails Carousel */}
          {activeTabAllowed && canUseFeature("viewer_images") && activeTab !== "overview" && (
            <div className={`flex min-w-0 flex-col justify-between ${activeTab === "tags" ? "w-full shrink-0 lg:col-start-1 lg:row-start-1 lg:self-start" : "flex-1"}`}>
              {/* Viewport Card */}
              <div
                ref={mediaContainerRef}
                className={`relative flex items-center justify-center overflow-hidden rounded-2xl border border-dark-border bg-dark-bg3/60 p-3 shadow-sm ${activeTab === "tags" ? "h-[clamp(240px,40vh,430px)] shrink-0" : "min-h-[220px] flex-1 lg:min-h-[280px]"}`}
              >
                {/* Selected Asset Name Badge Overlay (Only shown in Images tab) */}
                {activeTab === "images" && (
                  <>
                    <div className="absolute left-3 top-3 z-20 flex items-center gap-2 rounded-xl bg-black/70 px-3 py-1.5 backdrop-blur-md border border-dark-border text-xs font-semibold text-white shadow-sm pointer-events-none">
                      <Images size={13} className="text-indigo-600 dark:text-indigo-300 shrink-0" />
                      <span className="truncate max-w-[260px] sm:max-w-[420px]">{effectiveAssetName(asset, style.styleNo)}</span>
                    </div>
                    <button
                      type="button"
                      disabled={!canUseFeature("upload_media") || !freshMediaUrl}
                      onClick={() => { if (allowed("upload_media") && freshMediaUrl) setMediaEditorOpen(true); }}
                      className={`absolute ${styleHubPermanentLink(asset) ? "right-[6.25rem]" : "right-14"} top-3 z-20 inline-flex h-9 items-center gap-1.5 rounded-xl border border-dark-border bg-black/70 px-3 text-xs font-semibold text-white shadow-sm backdrop-blur-md transition-colors hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-50`}
                      title={asset.type === "image" ? "Crop image" : "Trim video"}
                      aria-label={`${asset.type === "image" ? "Crop" : "Trim"} ${effectiveAssetName(asset, style.styleNo)}`}
                    >
                      {asset.type === "image" ? <Crop size={15} /> : <Scissors size={15} />}
                      <span className="hidden sm:inline">{asset.type === "image" ? "Crop" : "Trim"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!canUseFeature("download")} onClick={() => { if (allowed("download")) void onDownload(asset); }}
                      className="absolute right-3 top-3 z-20 grid h-9 w-9 place-items-center rounded-xl border border-dark-border bg-black/70 text-white shadow-sm backdrop-blur-md transition-colors hover:bg-indigo-600 cursor-pointer"
                      title="Download asset"
                      aria-label={`Download ${effectiveAssetName(asset, style.styleNo)}`}
                    >
                      <Download size={16} />
                    </button>
                    {styleHubPermanentLink(asset) && (
                      <a
                        href={styleHubPermanentLink(asset)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="absolute right-14 top-3 z-20 grid h-9 w-9 place-items-center rounded-xl border border-dark-border bg-black/70 text-white shadow-sm backdrop-blur-md transition-colors hover:bg-indigo-600"
                        title="Open permanent link (never expires)"
                        aria-label={`Open permanent link for ${effectiveAssetName(asset, style.styleNo)}`}
                      >
                        <ExternalLink size={16} />
                      </a>
                    )}
                  </>
                )}

                {asset.type === "image" ? (
                  <StyleHubImage
                    src={imageMediaUrl}
                    thumbnailSrc={asset.thumbnailUrl}
                    alt={effectiveAssetName(asset, style.styleNo)}
                    onClick={() => { if (allowed("viewer_image") && allowed("viewer_images")) setIsZoomed(true); }}
                    title="Click to expand image"
                    className="max-h-full max-w-full rounded-lg object-contain transition-transform duration-300 ease-out cursor-pointer hover:scale-105"
                  />
                ) : (
                  freshMediaUrl ? <StyleHubVideo key={`${activeTab}:${asset.id}`} src={freshMediaUrl} active={activeTab === "images" || activeTab === "tags"} className="max-h-full max-w-full rounded-lg" /> : loadingVideo
                )}
                {style.assets.length > 1 && (
                  <>
                    <button
                      onClick={() => move(-1)}
                      className="absolute left-4 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white text-slate-900 shadow-md transition-all hover:bg-slate-100 hover:scale-105 cursor-pointer z-20"
                      title="Previous asset"
                    >
                      <ChevronLeft size={18} className="text-black" />
                    </button>
                    <button
                      onClick={() => move(1)}
                      className="absolute right-4 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white text-slate-900 shadow-md transition-all hover:bg-slate-100 hover:scale-105 cursor-pointer z-20"
                      title="Next asset"
                    >
                      <ChevronRight size={18} className="text-black" />
                    </button>
                  </>
                )}
              </div>

              {/* Thumbnail Carousel Bar with Multi-Select for Canva */}
              <div className="mt-2.5 shrink-0 rounded-2xl border border-dark-border bg-dark-bg3/50 backdrop-blur-md p-2.5 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-dark-border text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-dark-text text-xs shrink-0">Assets ({style.assets.length})</span>
                    <span className="rounded-full bg-cyan-500/20 border border-cyan-500/30 px-2 py-0.5 text-[10px] font-medium text-cyan-700 dark:text-cyan-300 shrink-0">
                      {selectedAssetIds.length} selected for Canva
                    </span>
                    {activeTab === "images" && (
                      <span className="truncate max-w-[200px] sm:max-w-[320px] rounded-lg bg-indigo-500/20 border border-indigo-500/30 px-2.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                        Selected: {effectiveAssetName(asset, style.styleNo)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[10px]">
                    {style.assets.some(a => styleHubPermanentLink(a)) && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const links = style.assets.map(a => styleHubPermanentLink(a)).filter((link): link is string => Boolean(link));
                            navigator.clipboard.writeText(links.join("\n"))
                              .then(() => onNotice(`Copied ${links.length} permanent link${links.length === 1 ? "" : "s"}`))
                              .catch(() => onNotice("Could not copy the links"));
                          }}
                          className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300 hover:text-indigo-500 font-semibold hover:underline cursor-pointer"
                          title="Copy the permanent link of every asset, one per line"
                        >
                          <Link2 size={11} /> Copy all links ({style.assets.filter(a => styleHubPermanentLink(a)).length})
                        </button>
                        <span className="text-dark-text3/50">|</span>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={!canUseFeature("viewer_canva")} onClick={() => { if (allowed("viewer_canva")) setSelectedAssetIds(style.assets.map((a) => a.id)); }}
                      className="text-cyan-700 dark:text-cyan-300 hover:text-cyan-600 font-semibold hover:underline cursor-pointer"
                    >
                      Select all ({style.assets.length})
                    </button>
                    <span className="text-dark-text3/50">|</span>
                    <button
                      type="button"
                      disabled={!canUseFeature("viewer_canva")} onClick={() => { if (allowed("viewer_canva")) setSelectedAssetIds([asset.id]); }}
                      className="text-dark-text3 hover:text-dark-text font-semibold hover:underline cursor-pointer"
                    >
                      Select current only
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 overflow-x-auto p-0.5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                  {style.assets.map((a) => {
                    const isCurrent = a.id === asset.id;
                    const isSelected = selectedAssetIds.includes(a.id);
                    return (
                      <div
                        key={a.id}
                        onClick={() => onSelect(a.id)}
                        onMouseEnter={() => preloadStyleHubImage(a)}
                        className={`group relative h-14 w-14 shrink-0 overflow-hidden rounded-xl border-2 transition-all cursor-pointer ${
                          isCurrent
                            ? "border-indigo-400 ring-2 ring-indigo-400/40"
                            : isSelected
                            ? "border-cyan-400/80 opacity-90 hover:opacity-100"
                            : "border-dark-border opacity-50 hover:border-dark-border2 hover:opacity-90"
                        }`}
                        title={`${effectiveAssetName(a, style.styleNo)} (Click to preview)`}
                      >
                        {/* Checkbox for Canva Selection */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleAssetSelect(a.id);
                          }}
                          className={`absolute left-1 top-1 z-10 grid h-3.5 w-3.5 place-items-center rounded border transition-all cursor-pointer ${
                            isSelected
                              ? "border-cyan-400 bg-cyan-500 text-slate-950 shadow-xs"
                              : "border-white/60 bg-black/40 text-transparent hover:border-white hover:bg-black/60"
                          }`}
                          disabled={!canUseFeature("viewer_canva")}
                          title={isSelected ? "Deselect for Canva" : "Select for Canva"}
                        >
                          <Check size={9} className={isSelected ? "stroke-[3.5]" : ""} />
                        </button>

                        {a.type === "image" ? (
                          <img
                            src={a.thumbnailUrl || a.url}
                            loading="lazy" decoding="async" alt={effectiveAssetName(a, style.styleNo)}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <StyleHubVideoThumbnail src={a.url} alt={effectiveAssetName(a, style.styleNo)} className="h-full w-full object-cover" />
                        )}
                        {styleHubPermanentLink(a) && (
                          <a
                            href={styleHubPermanentLink(a)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="absolute bottom-0.5 right-0.5 z-10 grid h-4 w-4 place-items-center rounded bg-black/60 text-white hover:bg-indigo-600"
                            title="Open permanent link (never expires)"
                            aria-label={`Open permanent link for ${effectiveAssetName(a, style.styleNo)}`}
                          >
                            <ExternalLink size={9} />
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Tags shares the same database-backed topic editor as Overview. */}
          {activeTabAllowed && activeTab === "tags" && (
            <div className="flex min-w-0 shrink-0 flex-col gap-4 lg:contents">
            {/* Tags Section */}
            <div className="flex h-[420px] min-h-[380px] min-w-0 flex-col lg:col-start-2 lg:row-start-1 lg:h-full lg:min-h-0">
              <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">
                <Tag size={13} /> Tags
              </h3>
              <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {renderOverviewWidget("tags")}
              </div>
            </div>

          </div>
        )}


        </div>
      </div>

      {canvaDropdownOpen && canUseFeature("viewer_canva") && activeTabAllowed && (
        <div className="tdo-dialog-scrim fixed inset-0 z-[12000] bg-black/35" onMouseDown={() => setCanvaDropdownOpen(false)}>
          <div
            role="dialog"
            aria-label="Choose Canva Whiteboard"
            className="absolute right-5 top-16 flex max-h-[min(680px,calc(100vh-5rem))] w-[min(440px,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 text-dark-text shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-dark-border px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold">Send to Canva</h3>
                <p className="text-[11px] text-dark-text3">Choose one Whiteboard for {selectedAssetIds.length} selected asset{selectedAssetIds.length === 1 ? "" : "s"}.</p>
              </div>
              <button type="button" onClick={() => setCanvaDropdownOpen(false)} className="grid h-8 w-8 place-items-center rounded-lg text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"><X size={15} /></button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-3 theme-scrollbar">
              {<PageLoadingBoundary loading={Boolean(canvaLoading)} compact skeleton={<PageSkeleton name="Canva whiteboards" variant="detail" className="!min-h-0 !h-auto"><SkCardGrid count={4} columns={2} cardHeight={128} /></PageSkeleton>}>{(canvaLoading) ? null : (canvaError ? (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-200">{canvaError}</div>
              ) : canvaPlacement ? (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                  <div className="flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-300"><Check size={16} /> Ready to place</div>
                  <p className="mt-2 text-xs leading-5 text-dark-text">{canvaPlacement.asset_count} asset{canvaPlacement.asset_count === 1 ? "" : "s"} sent to <strong>{canvaPlacement.destination.title}</strong> and ready to place in Canva.</p>
                  <p className="mt-2 text-[11px] text-dark-text3">Open this Whiteboard later, launch the StyleHub Canva app, then select Place Assets.</p>
                  {canvaPlacementStatus && <p className="mt-3 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">Status: {canvaPlacementStatus.status.replaceAll("_", " ")} · {canvaPlacementStatus.placed}/{canvaPlacementStatus.total} placed · {canvaPlacementStatus.failed + canvaPlacementStatus.ambiguous} errors</p>}
                </div>
              ) : canvaDesigns.length ? (
                <div className="space-y-2">
                  {canvaDesigns.map((design) => {
                    const selected = canvaDesignId === design.design_id;
                    return (
                      <button key={design.design_id} type="button" onClick={() => setCanvaDesignId(design.design_id)} className={`flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition-colors ${selected ? "border-cyan-400 bg-cyan-500/15" : "border-dark-border bg-dark-bg3/50 hover:bg-dark-bg3"}`}>
                        <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-dark-border bg-dark-bg3">{design.thumbnail?.url ? <img src={design.thumbnail.url} alt="" className="h-full w-full object-cover" /> : <span className="grid h-full place-items-center text-dark-text3"><Images size={17} /></span>}</div>
                        <div className="min-w-0 flex-1"><div className="truncate text-xs font-medium">{design.title}</div><div className="mt-1 text-[10px] font-semibold text-violet-600 dark:text-violet-300">Whiteboard</div></div>
                        <span className={`grid h-4 w-4 place-items-center rounded-full border ${selected ? "border-cyan-400 bg-cyan-400" : "border-slate-500"}`}>{selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-dark-text3">No Canva Whiteboards found.</div>
              ))}</PageLoadingBoundary>}
            </div>

            <div className="flex justify-end gap-2 border-t border-dark-border px-4 py-3">
              <button type="button" onClick={() => setCanvaDropdownOpen(false)} className="rounded-lg border border-dark-border px-3 py-2 text-xs font-medium text-dark-text hover:bg-dark-bg3">{canvaPlacement ? "Close" : "Cancel"}</button>
              {!canvaPlacement && <button aria-busy={Boolean(canvaSending)} type="button" disabled={!canUseFeature("canva_send") || !canvaDesignId || canvaSending || canvaLoading} onClick={() => void sendToSelectedWhiteboard()} className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-400 disabled:opacity-40">{canvaSending && <RefreshCw size={12} />}  {Boolean(canvaSending) ? "Sending…" : "Send to Canva"}</button>}
            </div>
          </div>
        </div>
      )}

      {mediaEditorOpen && canUseFeature("upload_media") && freshMediaUrl && (
        <StyleHubMediaEditor
          asset={asset}
          mediaUrl={freshMediaUrl}
          onClose={() => setMediaEditorOpen(false)}
          onSaved={(saved) => onMediaEdited(style.id, saved)}
          onNotice={(message) => onNotice(message)}
        />
      )}

      {/* Enlarged Image Preview Modal matching user screenshot */}
      {isZoomed && canUseFeature("viewer_image") && canUseFeature("viewer_images") && activeTabAllowed && asset.type === "image" && (
        <div
          className="tdo-dialog-scrim fixed inset-0 z-[12000] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4 sm:p-10 animate-fade-in dark:bg-black/75"
          onClick={() => setIsZoomed(false)}
        >
          {/* Top-right close button positioned outside the image */}
          <button
            onClick={() => setIsZoomed(false)}
            className="absolute right-5 top-5 z-50 grid h-9.5 w-9.5 place-items-center rounded-full bg-white text-slate-800 shadow-2xl border border-slate-200 transition-transform hover:scale-110 hover:bg-slate-100 dark:border-white/20 dark:bg-slate-900 dark:text-white cursor-pointer"
            title="Close image view"
          >
            <X size={18} className="stroke-[2.5]" />
          </button>

          {/* Left/Right navigation arrow buttons positioned outside the image */}
          {style.assets.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  move(-1);
                }}
                className="absolute left-4 sm:left-8 top-1/2 z-50 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-white text-slate-800 shadow-2xl border border-slate-200 transition-all hover:bg-slate-100 hover:scale-110 dark:border-white/20 dark:bg-slate-900 dark:text-white cursor-pointer"
                title="Previous image"
              >
                <ChevronLeft size={22} className="stroke-[2.5]" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  move(1);
                }}
                className="absolute right-4 sm:right-8 top-1/2 z-50 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-white text-slate-800 shadow-2xl border border-slate-200 transition-all hover:bg-slate-100 hover:scale-110 dark:border-white/20 dark:bg-slate-900 dark:text-white cursor-pointer"
                title="Next image"
              >
                <ChevronRight size={22} className="stroke-[2.5]" />
              </button>
            </>
          )}

          {/* Image card container without overlapping buttons */}
          <div
            className="relative max-h-[85vh] max-w-[82vw] shrink-0 overflow-hidden rounded-3xl bg-white shadow-2xl transition-all border border-slate-200/80 dark:bg-slate-900 dark:border-white/15"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              onMouseEnter={() => setIsHovered(true)}
              onMouseLeave={() => setIsHovered(false)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
                const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
                setZoomPos({ x, y });
              }}
              className="relative overflow-hidden rounded-3xl cursor-zoom-in"
            >
              <img
                src={imageMediaUrl}
                alt={effectiveAssetName(asset, style.styleNo)}
                style={{
                  transformOrigin: `${zoomPos.x}% ${zoomPos.y}%`,
                }}
                className={`max-h-[84vh] max-w-[82vw] rounded-3xl object-contain transition-transform duration-200 ease-out select-none ${
                  isHovered ? "scale-[1.9] sm:scale-[2.2]" : "scale-100"
                }`}
                title="Hover and move mouse to inspect details"
              />
            </div>
          </div>
        </div>
      )}
    </div></PageOverlay>
  );
}
