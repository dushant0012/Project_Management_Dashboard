import { PopupHeader } from "../components/ui/PopupHeader";
import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar, DASHBOARD_DATE_WINDOWS } from "../components/custom-pages/Filters";
import { dashboardPeriodRange, dashboardPeriodStart, type DashboardPeriod } from "../lib/dateRange";
import { compareTableCellValues } from "../lib/tableSorting";
import {
  PRODUCT_TABLE_HEADER_PILL, ProductTablePagination, ProductTableSortButton, RefreshButton,
  datePresetActions, type FiltersColumnsConfig, TableControlsWorkspace
} from "../components/custom-pages/Filters";
import { matchesTableDateRange, type TableDateRange } from "../lib/tableDateRange";
import ProductSelect from "../components/products/ProductSelect";

import type { PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { ProductTableView as ColorableTable } from "../components/table/ProductTableView";

import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { PanelAccessButton } from "../components/access/PanelAccessDialog";
import { DROPSHIP_ACCESS } from "../components/access/inventoryPanelAccess";
import { OrdersPageTitle as InventoryPageTitle } from "../components/orders/OrdersToolbar";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import WorkOrderPanel from "../components/workorders/WorkOrderPanel";
import {
  Search, RefreshCw, ExternalLink, Plus, X, ChevronLeft, ChevronRight,
  AlertTriangle, PackageCheck, ClipboardList, Check, Users,
  FileSpreadsheet, Shield, Maximize2, Columns3,
} from "lucide-react";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";

/* ── Dropship Checker ──────────────────────────────────────────
 * Sheet1 holds one row per dropship order; Sheet2 holds the line-item detail.
 * Both tabs come from the same spreadsheet through the shared template-sheet
 * API (`api.templateSheet.forSheet(key, tab)`), so no bespoke backend is
 * involved — the sheet key `dropship_checker` is registered in
 * backend/routes/merchandising/template_sheet.py.
 *
 * The Connection Sheet / Connections tabs deliberately mirror the Products
 * dashboard so the two read as one system.
 */

const SHEET_KEY = "dropship_checker";
const TAB_MAIN = "Sheet1";
const TAB_DETAIL = "Sheet2";
const PANEL_W = 480;

interface Props {
  auth: {
    user: any;
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
    sections?: SectionAccess | null;
  };
}

interface SheetColumn { name: string; col_index: number; letter?: string }
interface SheetRow { sheet_row: number; [key: string]: any }
interface SheetPayload {
  headers: string[];
  columns?: SheetColumn[];
  rows: SheetRow[];
  spreadsheet_id: string;
  sheet_name: string;
  source_url?: string;
}

const EMPTY_SHEET: SheetPayload = {
  headers: [], columns: [], rows: [], spreadsheet_id: "", sheet_name: "",
};

/* One hue per column so the eye can lock onto a column while scanning. Every
 * tone uses a `-400` text utility, which index.css already remaps to a dark ink
 * under `.light` — so a single class string stays legible in both themes. */
type Tone = "indigo" | "violet" | "blue" | "emerald" | "amber" | "rose";

const TONES: Record<Tone, string> = {
  indigo:  "border-indigo-500/25 bg-gradient-to-b from-indigo-500/15 to-indigo-500/5 text-indigo-400",
  violet:  "border-violet-500/25 bg-gradient-to-b from-violet-500/15 to-violet-500/5 text-violet-400",
  blue:    "border-blue-500/25 bg-gradient-to-b from-blue-500/15 to-blue-500/5 text-blue-400",
  emerald: "border-emerald-500/25 bg-gradient-to-b from-emerald-500/15 to-emerald-500/5 text-emerald-400",
  amber:   "border-amber-500/25 bg-gradient-to-b from-amber-500/15 to-amber-500/5 text-amber-400",
  rose:    "border-rose-500/25 bg-gradient-to-b from-rose-500/15 to-rose-500/5 text-rose-400",
};

const TONE_ORDER: Tone[] = ["indigo", "violet", "blue", "emerald", "amber", "rose"];

const ICON_TILE: Record<Tone, string> = {
  indigo:  "border-indigo-500/25 bg-gradient-to-b from-indigo-500/20 to-indigo-500/5 text-indigo-400",
  violet:  "border-violet-500/25 bg-gradient-to-b from-violet-500/20 to-violet-500/5 text-violet-400",
  blue:    "border-blue-500/25 bg-gradient-to-b from-blue-500/20 to-blue-500/5 text-blue-400",
  emerald: "border-emerald-500/25 bg-gradient-to-b from-emerald-500/20 to-emerald-500/5 text-emerald-400",
  amber:   "border-amber-500/25 bg-gradient-to-b from-amber-500/20 to-amber-500/5 text-amber-400",
  rose:    "border-rose-500/25 bg-gradient-to-b from-rose-500/20 to-rose-500/5 text-rose-400",
};

/* Shared depth recipe: a soft vertical gradient, a hairline top highlight and a
 * matching drop shadow. Used by every pill on the page so they read as one set. */
const SPATIAL =
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.10),0_1px_3px_rgba(0,0,0,0.12)]";

const PILL_BASE =
  "inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-full border " +
  `px-2 py-0.5 text-[9px] font-bold leading-none ${SPATIAL}`;

const CHIP_BASE =
  "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 " +
  `text-[10px] font-bold uppercase tracking-wide ${SPATIAL}`;

// Shown on the Work Orders integration card. The panel itself owns the real
// priority control now — this is documentation of what it accepts.
const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;

/* Every heading on the page is a pill, so titles are uniform wherever they sit —
 * banner, card or panel. */
function TitlePill({ tone = "indigo", icon: Icon, children }: {
  tone?: Tone;
  icon?: React.ElementType;
  children: React.ReactNode;
}) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${SPATIAL} ${TONES[tone]}`}>
      {Icon && <Icon size={12} className="shrink-0" />}
      {children}
    </span>
  );
}

function StatusPill({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`${PILL_BASE} ${ok ? TONES.emerald : TONES.rose}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${ok ? "bg-emerald-400 animate-pulse" : "bg-rose-400"}`} />
      {label}
    </span>
  );
}

function IntegrationCard({ icon: Icon, tone, title, connected, details, action }: {
  icon: React.ElementType;
  tone: Tone;
  title: string;
  connected: boolean;
  details?: { label: string; value: string }[];
  action?: { href: string; label: string };
}) {
  return (
    <div className="card border-dark-border transition-all duration-300 hover:border-indigo-500/30">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${SPATIAL} ${ICON_TILE[tone]}`}>
            <Icon size={15} />
          </div>
          <TitlePill tone={tone}>{title}</TitlePill>
        </div>
        <StatusPill ok={connected} label={connected ? "Connected" : "Not Found"} />
      </div>

      {details && details.length > 0 && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {details.map(d => (
            <div key={d.label} className="min-w-0 rounded-lg border border-dark-border bg-dark-bg3/25 px-3 py-2">
              <div className="text-[9px] uppercase tracking-wide text-dark-text3">{d.label}</div>
              <div className="truncate text-[11px] font-semibold text-dark-text2" title={d.value}>{d.value}</div>
            </div>
          ))}
        </div>
      )}

      {action && (
        <a
          href={action.href}
          target="_blank"
          rel="noopener noreferrer"
          className={`mt-3 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[10px] font-bold transition-all hover:border-indigo-500/60 ${SPATIAL} ${TONES.indigo}`}
        >
          <ExternalLink size={12} /> {action.label}
        </a>
      )}
    </div>
  );
}

/* ── Resizable modal ───────────────────────────────────────────
 * Same behaviour, default size and handle set as the Designer / Task Tracker
 * popups: opens at 80% × 88% of the viewport, drag any of the eight edges or
 * corners to resize, double-click the header to reset. Mechanics mirror
 * `useResizablePopup` in DesignerDetailsModal.tsx, which notes that copying
 * this hook is preferred over sharing it.
 *
 * Portalled to <body> so it escapes the page's overflow/stacking context, and
 * the backdrop is held off the nav rail with `--tdo-sidebar-w`.
 */
const POPUP_MIN_W = 520;
const POPUP_MIN_H = 380;

type PopupDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const POPUP_HANDLES: { dir: PopupDir; className: string }[] = [
  { dir: "n", className: "left-4 right-4 top-0 h-1.5 cursor-ns-resize" },
  { dir: "s", className: "bottom-0 left-4 right-4 h-1.5 cursor-ns-resize" },
  { dir: "w", className: "bottom-4 left-0 top-4 w-1.5 cursor-ew-resize" },
  { dir: "e", className: "bottom-4 right-0 top-4 w-1.5 cursor-ew-resize" },
  { dir: "nw", className: "left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize" },
  { dir: "ne", className: "right-0 top-0 h-3.5 w-3.5 cursor-nesw-resize" },
  { dir: "sw", className: "bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize" },
  { dir: "se", className: "bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize" },
];

function useResizablePopup() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState(() => ({
    w: Math.round(window.innerWidth * 0.8),
    h: Math.round(window.innerHeight * 0.88),
  }));

  const start = (event: React.MouseEvent, dir: PopupDir) => {
    event.preventDefault();
    event.stopPropagation();
    const box = ref.current;
    if (!box) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const { w: startW, h: startH } = size;
    /* A centred box grows from both sides at once, so a west or north drag
       counts double to keep the pointer on the edge it grabbed. */
    const dx = dir.includes("w") ? -2 : dir.includes("e") ? 2 : 0;
    const dy = dir.includes("n") ? -2 : dir.includes("s") ? 2 : 0;

    let next = { w: startW, h: startH };
    let frame = 0;
    /* Write straight to the node during the drag and commit to state on
       release — one paint per frame instead of a full re-render per move. */
    const paint = () => {
      frame = 0;
      box.style.width = `${next.w}px`;
      box.style.height = `${next.h}px`;
    };
    const onMove = (moveEvent: MouseEvent) => {
      next = {
        w: Math.max(POPUP_MIN_W, Math.min(window.innerWidth - 24, startW + (moveEvent.clientX - startX) * dx)),
        h: Math.max(POPUP_MIN_H, Math.min(window.innerHeight - 24, startH + (moveEvent.clientY - startY) * dy)),
      };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onUp = () => {
      if (frame) cancelAnimationFrame(frame);
      setSize(next);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };

    document.body.style.userSelect = "none";
    document.body.style.cursor = getComputedStyle(event.currentTarget as Element).cursor;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const reset = () =>
    setSize({ w: Math.round(window.innerWidth * 0.8), h: Math.round(window.innerHeight * 0.88) });

  return { ref, size, start, reset };
}

function SidePanel({ open, title, tone = "indigo", onClose, children, footer, headerActions, aside }: {
  open: boolean;
  title: string;
  tone?: Tone;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  headerActions?: React.ReactNode;
  /** Rendered beside the modal, not inside it — the Products dashboard docks
   *  its Work panel this way rather than nesting a second dialog. */
  aside?: React.ReactNode;
}) {
  const { ref, size, start, reset } = useResizablePopup();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      style={{ left: "var(--tdo-sidebar-w, 60px)" }}
      className="fixed bottom-0 right-0 top-0 z-[90] flex items-center justify-center gap-4 bg-black/50 p-4 sm:p-6"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        onClick={e => e.stopPropagation()}
        style={{
          width: size.w,
          height: size.h,
          // Leave room for the docked work panel instead of overflowing behind it.
          maxWidth: aside ? "calc(100% - 416px)" : "100%",
          maxHeight: "100%",
        }}
        className="relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-dark-border2 bg-dark-bg2 shadow-2xl"
      >
        {POPUP_HANDLES.map(h => (
          <div
            key={h.dir}
            onMouseDown={e => start(e, h.dir)}
            className={`absolute z-20 ${h.className}`}
          />
        ))}

        <div className="shrink-0" onDoubleClick={reset}><PopupHeader crumbs="Dropship checker" title={<TitlePill tone={tone}>{title}</TitlePill>} review={{ kind: "dropship_details", label: "Dropship details" }} actions={<>            {headerActions}
            <button
              onClick={reset}
              title="Reset size"
              aria-label="Reset size"
              className="rounded-lg p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"
            >
              <Maximize2 size={14} />
            </button>
            <button
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"
            >
              <X size={15} />
            </button>
</>} /></div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5 scrollbar-thin">{children}</div>
        {footer && <div className="shrink-0 border-t border-dark-border bg-dark-bg2 px-5 py-4">{footer}</div>}
      </div>

      {aside}
    </div>,
    document.body
  );
}

const URL_RE = /^(https?:\/\/|www\.)\S+$/i;
const isUrl = (v: string) => URL_RE.test(v.trim());
const hrefOf = (v: string) => (v.trim().startsWith("www.") ? `https://${v.trim()}` : v.trim());

/* A sheet cell. A URL collapses to a single icon rather than spilling a long
   string across the row, which is what made the table look ragged. Anything
   else edits in place and writes straight back to the sheet. */
function SheetCell({ value, canEdit, onSave }: {
  value: string;
  canEdit: boolean;
  onSave: (next: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setDraft(value); }, [value]);

  const commit = async () => {
    setEditing(false);
    if (draft === value) return;
    setBusy(true);
    try { await onSave(draft); } finally { setBusy(false); }
  };

  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === "Enter") { e.preventDefault(); void commit(); }
          if (e.key === "Escape") { setDraft(value); setEditing(false); }
        }}
        className="input-field w-full min-w-0 px-2 py-1 text-center text-[11px]"
      />
    );
  }

  if (isUrl(value)) {
    // Icon only, centred. No permanent edit affordance cluttering the row —
    // double-click opens the editor, the same gesture as a spreadsheet.
    return (
      <div className="flex justify-center" onDoubleClick={() => canEdit && setEditing(true)}>
        <a
          href={hrefOf(value)}
          target="_blank"
          rel="noopener noreferrer"
          title={canEdit ? `${value} (double-click to edit)` : value}
          aria-label="Open link"
          className={`inline-flex h-6 w-6 items-center justify-center rounded-md border transition-all hover:border-indigo-500/60 ${SPATIAL} ${TONES.indigo}`}
        >
          <ExternalLink size={11} />
        </a>
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={!canEdit || busy}
      onClick={() => canEdit && setEditing(true)}
      title={canEdit ? "Click to edit" : value}
      className={`block w-full truncate rounded px-1.5 py-1 text-center text-xs font-medium text-dark-text transition-colors ${
        canEdit ? "cursor-text hover:bg-dark-bg3/60" : "cursor-default"
      } ${busy ? "opacity-50" : ""}`}
    >
      {value || <span className="font-normal text-dark-text3">—</span>}
    </button>
  );
}

function Section({ title, tone = "indigo", children }: {
  title: string; tone?: Tone; children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <TitlePill tone={tone}>{title}</TitlePill>
      <div className="space-y-4 rounded-xl border border-dark-border bg-dark-bg3/25 p-4">{children}</div>
    </section>
  );
}

/* Labelled box — one shape for every read-only field in the modal, so a long
   record reads as a tidy grid instead of a ragged label/value list. */
function Field({ label, value }: { label: string; value: string }) {
  const url = isUrl(value);
  return (
    <div className="min-w-0 rounded-lg border border-dark-border bg-dark-bg2/60 px-3 py-2">
      <div className="truncate text-[9px] uppercase tracking-wide text-dark-text3" title={label}>{label}</div>
      {url ? (
        <a
          href={hrefOf(value)}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-400 hover:underline"
        >
          <ExternalLink size={10} /> Open
        </a>
      ) : (
        <div className="truncate text-[11px] font-semibold text-dark-text2" title={value}>
          {value || <span className="font-normal text-dark-text3">—</span>}
        </div>
      )}
    </div>
  );
}

type DropshipPeriod = DashboardPeriod;
function matchesDropshipPeriod(value: string, period: DropshipPeriod, now = new Date()): boolean {
  if (period === "all") return true;
  const trimmed = value.trim().replace(/\s+(PT|PST|PDT)$/i, "");
  const date = /^\d{5}(\.\d+)?$/.test(trimmed) ? new Date(new Date(1899, 11, 30).getTime() + Number(trimmed) * 86400000) : new Date(/^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00` : trimmed);
  if (Number.isNaN(date.getTime())) return false;
  if (period === "today" || period === "yesterday") { const start = new Date(now); start.setHours(0, 0, 0, 0); if (period === "yesterday") start.setDate(start.getDate() - 1); const end = new Date(start); end.setDate(end.getDate() + 1); return date >= start && date < end; }
  const cutoff = dashboardPeriodStart(period, now);
  return date >= cutoff && date <= now;
}

export default function DropshipCheckerPage({ auth }: Props) {
  // Per-person keys (Settings → Access Control → Configure) and global tab switches (Settings → Menu).
  const { dashboards } = useDashboardMenu();
  const dropshipDashboard = dashboards.find(item => item.id === "dropship_checker");
  const canUseDs = (name: string) =>
    canUseDashboardFeature(dropshipDashboard, `can_feature_dropship_${name}`, auth.user?.role, auth.sections?.dropship_checker, dashboards);
  const canEdit = auth.canEdit(SHEET_KEY) && canUseDs("edit_sheet");
  const canOpenDetails = canUseDs("row_details");

  const [tab, setTab] = useState<"overview" | "connection" | "connections">("overview");
  const visibleTabs = (["overview", "connection", "connections"] as const).filter(key =>
    key === "overview" || (canUseDs(key) && isDashboardTabOn(dashboards, "dropship_checker", key)));
  const activeTab = (visibleTabs as readonly string[]).includes(tab) ? tab : "overview";
  const inPanel = useWorkspaceSubtabs(visibleTabs.map(key => ({ key, label: key === "overview" ? "Overview" : key === "connection" ? "Connection Sheet" : "Connection" })), activeTab, key => setTab(key as never));

  const [main, setMain] = useState<SheetPayload>(EMPTY_SHEET);
  const [detail, setDetail] = useState<SheetPayload>(EMPTY_SHEET);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSynced, setLastSynced] = useState<Date | null>(null);

  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [addingRow, setAddingRow] = useState(false);

  /* Column visibility, persisted the way ProductsPage persists its own
     (`products.visibleColumns`). Keyed by column name so it survives a column
     being reordered in the sheet; unknown columns default to visible. */
  const COLS_PREF_KEY = "dropshipChecker.hiddenColumns";
  const [dateRange, setDateRange] = useUserPreferenceState<TableDateRange>("dropshipChecker.dateRange", { start: "", end: "" });
  const [rowSort, setRowSort] = useUserPreferenceState<{ column: number | null; dir: "asc" | "desc" }>("dropshipChecker.rowSort", { column: null, dir: "asc" });
  const toggleRowSort = (column: number) => setRowSort(previous => ({ column, dir: previous.column === column && previous.dir === "asc" ? "desc" : "asc" }));
  const [period, setPeriod] = useUserPreferenceState<DropshipPeriod>("dropshipChecker.period", "all");
  const [columnOrder, setColumnOrder] = useUserPreferenceState<string[]>("dropshipChecker.columnOrder", []);
  const [columnStyles, setColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("dropshipChecker.columnStyles", {});
  const updateColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));

  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(COLS_PREF_KEY);
      return new Set<string>(raw ? JSON.parse(raw) : []);
    } catch { return new Set<string>(); }
  });
  useEffect(() => {
    try { localStorage.setItem(COLS_PREF_KEY, JSON.stringify([...hiddenColumns])); } catch { /* private mode */ }
  }, [hiddenColumns]);

  const [detailRow, setDetailRow] = useState<SheetRow | null>(null);
  // Row actions can jump straight to the work panel inside the same modal.
  const [detailOpenWork, setDetailOpenWork] = useState(false);

  /* Both tabs are fetched together. Sheet2 is allowed to fail on its own — a
     spreadsheet with only Sheet1 is a legitimate state and must not block the
     main table from rendering. */
  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      const [m, d] = await Promise.all([
        api.templateSheet.forSheet(SHEET_KEY, TAB_MAIN).get(),
        api.templateSheet.forSheet(SHEET_KEY, TAB_DETAIL).get().catch(() => null),
      ]);
      setMain((m as SheetPayload) ?? EMPTY_SHEET);
      setDetail((d as SheetPayload) ?? EMPTY_SHEET);
      setLastSynced(new Date());
    } catch (e: any) {
      setError(e?.message || "Failed to load the Dropship Checker sheet.");
    } finally {
      setLoading(false);
      setSyncing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const columns: SheetColumn[] = useMemo(() => {
    if (main.columns?.length) return main.columns;
    return (main.headers || []).map((name, i) => ({ name, col_index: i }));
  }, [main]);

  const detailColumns: SheetColumn[] = useMemo(() => {
    if (detail.columns?.length) return detail.columns;
    return (detail.headers || []).map((name, i) => ({ name, col_index: i }));
  }, [detail]);

  /* The order identifier is not reliably the first column — on the live sheet
     column 0 is "Run Date (PT)". Pick it by name instead, skipping the near
     misses ("Order Date", "TDO Order Link") that a naive /order/ test would
     grab, and fall back to the first column only when nothing matches. */
  const keyIndex = useMemo(() => {
    const named = columns.map((c, i) => ({ i, n: (c.name || "").toLowerCase() }));
    const notDecoy = (n: string) => !/date|link|status|time/.test(n);
    const hit =
      named.find(x => /order|invoice/.test(x.n) && notDecoy(x.n)) ??
      named.find(x => /\bid\b|number|sku/.test(x.n) && notDecoy(x.n));
    return hit ? hit.i : 0;
  }, [columns]);

  const keyColumn = columns[keyIndex];

  /* The key column always stays visible: hiding it would remove the only way
     into the line-item detail. */
  const visibleColumns = useMemo(
    () => { const order = [...new Set([...columnOrder, ...columns.map(column => column.name || `__${column.col_index}`)])]; return columns.filter((c, i) => i === keyIndex || !hiddenColumns.has(c.name || `__${c.col_index}`)).sort((left, right) => order.indexOf(left.name || `__${left.col_index}`) - order.indexOf(right.name || `__${right.col_index}`)); },
    [columns, hiddenColumns, keyIndex, columnOrder]
  );

  const toggleColumn = (c: SheetColumn) => {
    const key = c.name || `__${c.col_index}`;
    setHiddenColumns(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const cellValue = useCallback(
    (row: SheetRow, col: SheetColumn) =>
      String(row[col.name] ?? row[`__col_${col.col_index}`] ?? "").trim(),
    []
  );

  const dateColumn = columns.find(column => /order.*date|date.*order/i.test(column.name)) || columns.find(column => /run.*date|date.*run/i.test(column.name)) || columns.find(column => /\bdate\b/i.test(column.name));
  useEffect(() => { setPage(1); }, [period, dateRange]);
  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const kept = main.rows.filter(row => (!dateColumn || (dateRange.start || dateRange.end ? matchesTableDateRange(cellValue(row, dateColumn), dateRange) : matchesDropshipPeriod(cellValue(row, dateColumn), period))) && (!q || columns.some(column => cellValue(row, column).toLowerCase().includes(q))));
    const column = columns.find(column => column.col_index === rowSort.column);
    if (!column) return kept;
    const direction = rowSort.dir === "asc" ? 1 : -1;
    return kept.sort((left, right) => direction * compareTableCellValues(cellValue(left, column), cellValue(right, column), /date|time/i.test(column.name)));
  }, [main.rows, columns, search, cellValue, dateColumn, period, dateRange, rowSort]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () => filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filteredRows, safePage, pageSize]
  );

  // A filter change that shortens the list must not strand the user on a page
  // that no longer exists.
  useEffect(() => { setPage(1); }, [search, pageSize, rowSort]);

  /* Sheet2 line items belonging to an order: any Sheet2 row carrying the order
     value in any cell. Sheets rarely agree on which column holds the key, so
     matching on the value rather than a fixed column is the resilient choice. */
  const lineItemsFor = useCallback((row: SheetRow | null) => {
    if (!row || !keyColumn) return [];
    const key = cellValue(row, keyColumn).toLowerCase();
    if (!key) return [];
    return detail.rows.filter(dr =>
      detailColumns.some(c => String(dr[c.name] ?? dr[`__col_${c.col_index}`] ?? "").trim().toLowerCase() === key)
    );
  }, [detail.rows, detailColumns, keyColumn, cellValue]);

  const sheetUrl = main.source_url
    || (main.spreadsheet_id ? `https://docs.google.com/spreadsheets/d/${main.spreadsheet_id}/edit` : "");

  const lastSyncedLabel = lastSynced ? lastSynced.toLocaleString() : "—";

  const handleAddRow = async () => {
    if (!canEdit || addingRow) return;
    setAddingRow(true);
    try {
      await api.templateSheet.forSheet(SHEET_KEY, TAB_MAIN).addRow({ values: columns.map(() => "") });
      await load({ silent: true });
    } catch (e: any) {
      setError(e?.message || "Could not add a row to the sheet.");
    } finally {
      setAddingRow(false);
    }
  };

  const handleSync = async () => { setSyncing(true); await load({ silent: true }); };

  /* Optimistic in-place write: the cell shows the new value immediately and the
     sheet is updated behind it. A failure surfaces the error and reloads, so the
     table never keeps a value the sheet rejected. */
  const saveCell = useCallback(async (sheetRow: number, colIndex: number, colName: string, value: string) => {
    setMain(prev => ({
      ...prev,
      rows: prev.rows.map(r =>
        r.sheet_row === sheetRow ? { ...r, [colName]: value, [`__col_${colIndex}`]: value } : r
      ),
    }));
    try {
      await api.templateSheet.forSheet(SHEET_KEY, TAB_MAIN).updateCell({
        sheet_row: sheetRow, col_index: colIndex, value,
      });
    } catch (e: any) {
      setError(e?.message || "Could not save that cell.");
      await load({ silent: true });
    }
  }, [load]);

  const columnId = (column: SheetColumn) => column.name || `__${column.col_index}`;
  const columnLabel = (column: SheetColumn) => columnStyles[`native:${column.col_index}`]?.label || column.name || `Col ${column.col_index + 1}`;
  const findColumn = (label: string) => columns.find(column => columnLabel(column) === label);
  const orderedColumns = [...columns].sort((left, right) => { const order = [...new Set([...columnOrder, ...columns.map(columnId)])]; return order.indexOf(columnId(left)) - order.indexOf(columnId(right)); });
  const columnsConfig: FiltersColumnsConfig = {
    columns: orderedColumns.map(columnLabel), visibleColumns: visibleColumns.map(columnLabel), lockedColumns: keyColumn ? [columnLabel(keyColumn)] : [],
    onToggleColumn: label => { const column = findColumn(label); if (column && column.col_index !== keyColumn?.col_index) toggleColumn(column); },
    onShowAll: () => setHiddenColumns(new Set()), onReset: () => { setHiddenColumns(new Set()); setColumnOrder(columns.map(columnId)); },
    onReorder: (source, target) => { const from = findColumn(source), to = findColumn(target); if (!from || !to) return; const order = orderedColumns.map(columnId); const index = order.indexOf(columnId(to)); order.splice(order.indexOf(columnId(from)), 1); order.splice(index, 0, columnId(from)); setColumnOrder(order); },
    columnOverrides: Object.fromEntries(columns.map(column => [columnLabel(column), columnStyles[`native:${column.col_index}`] || {}])),
    onUpdateOverride: (label, patch) => { const column = findColumn(label); if (column) updateColumnStyle(`native:${column.col_index}`, { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }); },
    onDeleteColumn: label => { const column = findColumn(label); if (column && column.col_index !== keyColumn?.col_index) setHiddenColumns(previous => new Set([...previous, columnId(column)])); },
  };
  const calendarRange = dateRange.start || dateRange.end ? dateRange : dashboardPeriodRange(period);
  return (
    <PC.Provider resizable panelKey="dropship_checker" user={auth.user} columnStyles={columnStyles} onColumnStyleChange={updateColumnStyle}>
    <TableControlsWorkspace key={activeTab} scope="DropshipCheckerPage" renderToolbar={table => <FilterToolbar {...table}
      updatedAt={lastSynced}
      columns={activeTab === "overview" && columns.length > 0 ? <PC.MasterToolbar native={columnsConfig} onRenameNative={canEdit ? (label, next) => { const column = findColumn(label); if (column) updateColumnStyle(`native:${column.col_index}`, { label: next }); } : undefined} /> : table.columns}
      dateRange={activeTab === "overview" && dateColumn ? { startDate: calendarRange.start, endDate: calendarRange.end, presetsInCalendar: true, onChange: (start, end) => { setDateRange({ start, end }); setPeriod("all"); } } : undefined}
      period={activeTab === "overview" && dateColumn ? { label: `Filter by ${dateColumn.name}`, value: !dateRange.start && !dateRange.end && /^\d+d$/.test(period) ? Number.parseInt(period, 10) : null, options: period === "14d" ? [7, 14, 30, 60, 90] : DASHBOARD_DATE_WINDOWS, onChange: days => { setDateRange({ start: "", end: "" }); setPeriod(`${days}d` as DropshipPeriod); } } : undefined}
      presets={activeTab === "overview" && dateColumn ? datePresetActions(["today", "yesterday", "24h", "mtd", "ytd", "all"] as const, dateRange.start || dateRange.end ? null : period, value => { setDateRange({ start: "", end: "" }); setPeriod(value); }) : undefined}
      actions={<>
        <PanelAccessButton config={DROPSHIP_ACCESS} isAdmin={auth.user?.role === "admin"} />
        {activeTab === "overview" && <RefreshButton onRefresh={handleSync} refreshing={syncing} disabled={loading} label="Sync" busyLabel="Syncing..." />}
      </>}
      refresh={{ onRefresh: () => load(), disabled: loading, refreshing: loading && Boolean(lastSynced) }}
    />}>
    <div className="w-full min-w-0 max-w-full overflow-x-hidden px-4 pb-6 pt-4 sm:px-6 space-y-4">
      {/* ── Header ─────────────────────────────────────────── */}
      <div className="flex flex-col gap-3 border-b border-dark-border pb-3 md:flex-row md:items-center md:justify-between md:gap-4">
        <InventoryPageTitle><div className="flex items-center gap-3">
          <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${SPATIAL} ${ICON_TILE.indigo}`}>
            <PackageCheck size={15} />
          </div>
          <PanelTitle className="text-xl font-bold text-dark-text">Dropship Checker</PanelTitle>
        </div></InventoryPageTitle>
      </div>

      {/* ── Tabs ───────────────────────────────────────────── */}
      {!inPanel && <div className="flex gap-1 overflow-x-auto border-b border-dark-border pb-0 scrollbar-none">
        {([
          { key: "overview", label: "Overview" },
          { key: "connection", label: "Connection Sheet" },
          { key: "connections", label: "Connection" },
        ] as const).filter(t => (visibleTabs as readonly string[]).includes(t.key)).map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`shrink-0 rounded-t-lg px-4 py-2 text-xs font-medium transition-colors ${
              activeTab === t.key
                ? "-mb-px border border-dark-border border-b-dark-bg2 bg-dark-bg2 text-dark-text"
                : "text-dark-text3 hover:text-dark-text2"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>}

      {error && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[11px] font-semibold text-amber-400">
          <AlertTriangle size={14} className="shrink-0" />
          <span className="min-w-0 flex-1">{error}</span>
          <button
            onClick={() => load()}
            className="shrink-0 rounded-full border border-amber-500/30 px-2.5 py-1 text-[10px] font-semibold hover:bg-amber-500/15"
          >
            Retry
          </button>
        </div>
      )}

      {/* ── OVERVIEW / SHEET 1 ─────────────────────────────── */}
      {activeTab === "overview" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="relative">
              <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search orders..."
                className="input-field h-9 text-xs w-56 pl-8 pr-3.5"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] text-dark-text3">
                {filteredRows.length} of {main.rows.length} shown
              </span>
              {canEdit && (
                <button aria-busy={Boolean(addingRow)} onClick={handleAddRow} disabled={addingRow} className="btn-primary py-1 px-3 disabled:opacity-50">
                  <Plus size={11} />  {Boolean(addingRow) ? "Adding…" : "Row"}
                </button>
              )}
            </div>
          </div>

          <PageLoadingBoundary skeletonKey="dropship_checker" tab={activeTab} contentOnly scope="page" name="Dropship Checker" variant="table" loading={loading && !lastSynced} error={Boolean(error)} columns={columns.map(column => ({ key: String(column.col_index), label: column.name, kind: "text" as const }))}>
          {columns.length === 0 ? (
            /* An empty spreadsheet is a normal starting state, not an error. */
            <div className="card py-16 text-center">
              <PackageCheck size={30} className="mx-auto mb-2 text-dark-text3 opacity-40" />
              <p className="text-xs font-semibold text-dark-text3">This sheet is empty</p>
              {sheetUrl && (
                <a
                  href={sheetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`mt-3 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[10px] font-bold ${SPATIAL} ${TONES.indigo}`}
                >
                  <ExternalLink size={11} /> Open Sheet
                </a>
              )}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-dark-border shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
              <div className="w-full max-h-[65vh] overflow-auto">
                <ColorableTable id="DropshipCheckerPage-1" label="Dropship orders" order={columnOrder} onOrderChange={setColumnOrder} manageColumns={false} lockedColumns={keyColumn ? [columnId(keyColumn)] : []}><table className="w-full text-xs">
                  <thead>
                    <tr className="border-b-2 border-dark-border bg-gradient-to-b from-dark-bg2 to-dark-bg2/60">
                      {visibleColumns.map((c, i) => (
                        <th key={c.col_index} data-col={columnId(c)} aria-sort={rowSort.column === c.col_index ? rowSort.dir === "asc" ? "ascending" : "descending" : "none"} style={columnStyles[`native:${c.col_index}`]?.color ? { backgroundColor: `${columnStyles[`native:${c.col_index}`].color}25` } : undefined} className="px-2 py-2.5 text-center">
                          <span className="flex justify-center">
                            <ProductTableSortButton direction={rowSort.column === c.col_index ? rowSort.dir : undefined} onSort={() => toggleRowSort(c.col_index)}>
                              {`${columnStyles[`native:${c.col_index}`]?.emoji || ""}${columnLabel(c)}`}
                            </ProductTableSortButton>
                          </span>
                        </th>
                      ))}
                      <th data-col="__actions" style={{ width: 128 }} className="px-4 py-2.5 text-center">
                        <span className="flex justify-center">
                          <span className={PRODUCT_TABLE_HEADER_PILL}>Actions</span>
                        </span>
                      </th>
                      <PC.Headers />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dark-border/50">
                    {filteredRows.length === 0 && (
                      <tr>
                        <PC.Span>
                          <td colSpan={visibleColumns.length + 1} className="py-16 text-center">
                            <Search size={28} className="mx-auto mb-2 text-dark-text3 opacity-40" />
                            <p className="text-xs font-semibold text-dark-text3">No rows match your search</p>
                            <button
                              onClick={() => setSearch("")}
                              className="mt-3 inline-flex items-center rounded-full border border-dark-border bg-dark-bg3/50 px-3 py-1 text-[10px] font-semibold text-dark-text2 hover:border-indigo-500/40 hover:text-indigo-400"
                            >
                              Clear Search
                            </button>
                          </td>
                        </PC.Span>
                      </tr>
                    )}
                    {pagedRows.map(row => (
                      <tr key={row.sheet_row} className="group transition-colors hover:bg-dark-bg3/50 h-10">
                        {visibleColumns.map((c, i) => {
                          const value = cellValue(row, c);
                          // The order identifier is the entry point to Sheet 2.
                          if (c.col_index === keyColumn?.col_index) {
                            return (
                              <td key={c.col_index} style={columnStyles[`native:${c.col_index}`]?.color ? { backgroundColor: `${columnStyles[`native:${c.col_index}`].color}25` } : undefined} className="px-2 py-2 text-center align-middle">
                                <button
                                  onClick={() => { if (!canOpenDetails) return; setDetailRow(row); setDetailOpenWork(false); }}
                                  className={`${PILL_BASE} max-w-full transition-all hover:border-indigo-500/60 ${TONES.indigo}`}
                                  title="View line-item detail"
                                >
                                  <span className="truncate">{value || "—"}</span>
                                </button>
                              </td>
                            );
                          }
                          return (
                            <td key={c.col_index} style={columnStyles[`native:${c.col_index}`]?.color ? { backgroundColor: `${columnStyles[`native:${c.col_index}`].color}25` } : undefined} className="max-w-[220px] px-2 py-2 text-center align-middle">
                              <SheetCell
                                value={value}
                                canEdit={canEdit}
                                onSave={next => saveCell(row.sheet_row, c.col_index, c.name, next)}
                              />
                            </td>
                          );
                        })}
                        <td data-col="__actions" className="px-4 py-2 text-center align-middle">
                          <button
                            onClick={() => { if (!canOpenDetails) return; setDetailRow(row); setDetailOpenWork(true); }}
                            className={`inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-full border border-dark-border bg-gradient-to-b from-dark-bg3/70 to-dark-bg3/30 px-3 py-1.5 text-[10px] font-semibold text-dark-text2 transition-all hover:border-indigo-500/40 hover:text-indigo-400 ${SPATIAL}`}
                          >
                            <ClipboardList size={11} /> Assign
                          </button>
                        </td>
                        <PC.Cells rowId={keyColumn ? cellValue(row, keyColumn) || null : null} />
                      </tr>
                    ))}
                  </tbody>
                </table></ColorableTable>
              </div>
              <ProductTablePagination page={safePage} totalPages={totalPages} pageSize={pageSize} totalCount={filteredRows.length} onPageChange={setPage} noun="orders" className="font-bold"
                pageSizeControl={<ProductSelect aria-label="Rows per page" value={pageSize} onChange={event => setPageSize(Number(event.target.value))} className="input-field h-8 min-w-[90px] text-[10px] font-bold" menuClassName="[&_[role=option]]:font-bold">{[25, 50, 100, 250].map(size => <option key={size} value={size}>{size}/page</option>)}</ProductSelect>} />
            </div>
          )}
          </PageLoadingBoundary>
        </div>
      )}

      {/* ── CONNECTION SHEET ───────────────────────────────── */}
      {/* Mirrors the Products dashboard: an indigo banner, then a matrix whose
          sticky first column labels the rows "Connection" and "Updated At". */}
      {activeTab === "connection" && (
        <div className="space-y-4">
          <div className="card overflow-hidden">
            <div className="overflow-auto">
              <ColorableTable id="DropshipCheckerPage-2" label="Connection Sheet"><table className="w-full min-w-max table-fixed text-xs">
                <thead>
                  <tr className="border-b-2 border-dark-border">
                    <th className="sticky left-0 z-20 w-[150px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left">
                      <span className={PRODUCT_TABLE_HEADER_PILL}>Row</span>
                    </th>
                    {columns.length === 0 ? (
                      <th className="w-[220px] bg-dark-bg2 px-2 py-2.5 text-left">
                        <span className={PRODUCT_TABLE_HEADER_PILL}>Column</span>
                      </th>
                    ) : columns.map((col, i) => (
                      <th key={col.col_index} className="w-[170px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left last:border-r-0">
                        <span className={PRODUCT_TABLE_HEADER_PILL}>
                          <span className="max-w-[130px] truncate" title={col.name}>{col.name || `Col ${col.col_index + 1}`}</span>
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-dark-border/50 h-10">
                    <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-2 py-2 font-bold text-indigo-200">Connection</td>
                    {columns.length === 0 ? (
                      <td className="px-2 py-2 text-dark-text3">—</td>
                    ) : columns.map(col => (
                      <td key={col.col_index} className="w-[170px] border-r border-dark-border/50 px-2 py-2 text-dark-text2 last:border-r-0">
                        <span className="inline-flex max-w-full items-center rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] font-semibold">
                          <span className="truncate" title={`${TAB_MAIN} · Column ${col.letter || col.col_index + 1}`}>
                            {`${TAB_MAIN} · ${col.letter || col.col_index + 1}`}
                          </span>
                        </span>
                      </td>
                    ))}
                  </tr>
                  <tr className="h-10">
                    <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-2 py-2 font-bold text-emerald-200">Updated At</td>
                    {columns.length === 0 ? (
                      <td className="px-2 py-2 text-dark-text3">—</td>
                    ) : columns.map(col => (
                      <td key={col.col_index} className="border-r border-dark-border/50 px-2 py-2 text-dark-text2 last:border-r-0">
                        <span className="block truncate" title={lastSyncedLabel}>{lastSyncedLabel}</span>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table></ColorableTable>
            </div>
          </div>

        </div>
      )}

      {/* ── CONNECTIONS (diagnostics) ──────────────────────── */}
      {activeTab === "connections" && (
        <div className="space-y-4">
          {/* One route to the sheet on this tab — it lives on the Google Sheets
              API card below, where it belongs. A second copy in this banner was
              just the same link twice. */}
          <div className="flex items-center gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
            <TitlePill tone="indigo" icon={Shield}>Connection Diagnostics</TitlePill>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <IntegrationCard
              icon={FileSpreadsheet}
              tone="emerald"
              title="Google Sheets API"
              connected={!error && !!main.spreadsheet_id}
              details={[
                { label: "Spreadsheet ID", value: main.spreadsheet_id || "—" },
                { label: "Tabs", value: `${TAB_MAIN} · ${TAB_DETAIL}` },
                { label: "Last Synced", value: lastSyncedLabel },
              ]}
              action={sheetUrl ? { href: sheetUrl, label: "Open Sheet" } : undefined}
            />
            <IntegrationCard
              icon={Users}
              tone="amber"
              title="Work Orders Service"
              connected
              details={[
                { label: "Endpoint", value: "/work-orders" },
                { label: "Source Tag", value: SHEET_KEY },
                { label: "Priorities", value: PRIORITIES.join(" · ") },
              ]}
            />
          </div>
        </div>
      )}

      {/* ── Sheet 2 detail panel ───────────────────────────── */}
      <SheetDetailPanel
        row={detailRow}
        keyColumn={keyColumn}
        columns={columns}
        detailColumns={detailColumns}
        lineItems={lineItemsFor(detailRow)}
        hasDetailTab={detailColumns.length > 0}
        openWork={detailOpenWork}
        onClose={() => { setDetailRow(null); setDetailOpenWork(false); }}
        cellValue={cellValue}
      />
    </div>
    </TableControlsWorkspace></PC.Provider>
  );
}

/* ── Sheet 2 detail ────────────────────────────────────────── */
function SheetDetailPanel({
  row, keyColumn, columns, detailColumns, lineItems, hasDetailTab, onClose, openWork, cellValue,
}: {
  row: SheetRow | null;
  keyColumn?: SheetColumn;
  columns: SheetColumn[];
  detailColumns: SheetColumn[];
  lineItems: SheetRow[];
  hasDetailTab: boolean;
  onClose: () => void;
  openWork?: boolean;
  cellValue: (r: SheetRow, c: SheetColumn) => string;
}) {
  const [detailSort, setDetailSort] = useState<{ column: number | null; dir: "asc" | "desc" }>({ column: null, dir: "asc" });
  const sortedLineItems = useMemo(() => {
    const column = detailColumns.find(column => column.col_index === detailSort.column);
    if (!column) return lineItems;
    return [...lineItems].sort((left, right) => (detailSort.dir === "asc" ? 1 : -1) * compareTableCellValues(cellValue(left, column), cellValue(right, column), /date|time/i.test(column.name)));
  }, [lineItems, detailColumns, detailSort, cellValue]);
  const orderKey = row && keyColumn ? cellValue(row, keyColumn) : "";
  const [showWork, setShowWork] = useState(!!openWork);

  // Follow the row that opened the modal, so the panel state never carries over.
  useEffect(() => { setShowWork(!!openWork); }, [row, openWork]);

  /* Same description shape the other dashboards hand the panel: the record's
     own fields, one per line. */
  const workDescription = row
    ? columns
        .map(c => { const v = cellValue(row, c); return v ? `${c.name || `Col ${c.col_index + 1}`}: ${v}` : null; })
        .filter(Boolean)
        .join("\n")
    : "";

  return (
    <SidePanel
      open={!!row}
      title={orderKey ? `Order ${orderKey}` : "Order Detail"}
      onClose={onClose}
      headerActions={
        !showWork && (
          <button
            onClick={() => setShowWork(true)}
            title="Open Work Panel"
            className="flex items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-bold text-indigo-300 transition-colors hover:bg-indigo-500/25"
          >
            <ClipboardList size={13} />
            <span>WORK</span>
          </button>
        )
      }
      aside={
        showWork && row ? (
          /* The shared panel every other dashboard uses — Products, Customer
             Master, Collection, SOP and the Task Tracker all mount this exact
             component, so work orders raised here behave identically. */
          <div className="flex w-[400px] shrink-0 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
            <WorkOrderPanel
              itemId={orderKey || String(row.sheet_row)}
              itemType="general"
              titlePrefix="Dropship Task: "
              initialDescription={workDescription}
              onClose={() => setShowWork(false)}
            />
          </div>
        ) : null
      }
    >
      {row && (
        <>
          <Section title="Order Record" tone="indigo">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {columns.map(c => (
                <Field
                  key={c.col_index}
                  label={c.name || `Col ${c.col_index + 1}`}
                  value={cellValue(row, c)}
                />
              ))}
            </div>
          </Section>

          <Section title={`Line Items (${lineItems.length})`} tone="violet">
            {!hasDetailTab || lineItems.length === 0 ? (
              <p className="text-[11px] text-dark-text3">No line items found.</p>
            ) : (
              <div className="overflow-hidden rounded-xl border border-dark-border">
                <div className="w-full max-h-[65vh] overflow-auto">
                  <ColorableTable id="DropshipCheckerPage-3" label="Line Items" localControls><table className="w-full text-xs">
                    <thead>
                      <tr className="border-b-2 border-dark-border bg-dark-bg2">
                        <th className="px-2 py-2.5 text-center">
                          <span className="flex justify-center">
                            <span className={PRODUCT_TABLE_HEADER_PILL}>#</span>
                          </span>
                        </th>
                        {detailColumns.map((c, i) => (
                          <th key={c.col_index} aria-sort={detailSort.column === c.col_index ? detailSort.dir === "asc" ? "ascending" : "descending" : "none"} className="px-2 py-2.5 text-center">
                            <span className="flex justify-center">
                              <ProductTableSortButton direction={detailSort.column === c.col_index ? detailSort.dir : undefined} onSort={() => setDetailSort(previous => ({ column: c.col_index, dir: previous.column === c.col_index && previous.dir === "asc" ? "desc" : "asc" }))}>
                                {c.name || `Col ${c.col_index + 1}`}
                              </ProductTableSortButton>
                            </span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-dark-border/50">
                      {sortedLineItems.map((li, idx) => (
                        <tr key={li.sheet_row} className="transition-colors hover:bg-dark-bg3/50 h-10">
                          <td className="px-2 py-2 text-center align-middle tabular-nums text-dark-text3">{idx + 1}</td>
                          {detailColumns.map(c => {
                            const v = String(li[c.name] ?? li[`__col_${c.col_index}`] ?? "").trim();
                            return (
                              <td key={c.col_index} className="max-w-[200px] px-2 py-2 text-center align-middle">
                                {isUrl(v) ? (
                                  <a
                                    href={hrefOf(v)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={v}
                                    aria-label="Open link"
                                    className={`inline-flex h-6 w-6 items-center justify-center rounded-md border transition-all hover:border-indigo-500/60 ${SPATIAL} ${TONES.indigo}`}
                                  >
                                    <ExternalLink size={11} />
                                  </a>
                                ) : (
                                  <span className="block truncate font-medium text-dark-text" title={v}>
                                    {v || <span className="font-normal text-dark-text3">—</span>}
                                  </span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table></ColorableTable>
                </div>
              </div>
            )}
          </Section>
        </>
      )}
    </SidePanel>
  );
}
