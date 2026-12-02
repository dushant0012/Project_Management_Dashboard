import { PopupHeader } from "./ui/PopupHeader";
import { FilterToolbar } from "./custom-pages/Filters";
import { ColumnVisibilityMenu } from "./table/ColumnVisibilityMenu";
import { CustomDropdown } from "./ui/CustomDropdown";
import ColorableTable from "./table/ColorableTable";
/**
 * Missing — catalog gaps against verified competitor sources.
 *
 * Two parts, as asked for on the walkthrough: the gaps themselves, and the
 * registry of which two sources each vendor is checked against.
 *
 * Only problems reach this screen. A row we already sell at the same or a
 * better price is not work, so the backend never stores it; what lands here is
 * a style we do not carry, or one whose colour range we are short of.
 *
 * Everything renders from the local mirror, which is why ~2,600 rows open
 * instantly. The tracker itself takes ~35s to walk and is touched only by Sync
 * and by the monthly job, never by a render.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { OrdersToolbarContext } from "./orders/OrdersToolbar";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, CheckCircle, ChevronDown, ChevronsUpDown, ChevronUp, Download, ExternalLink, FileSpreadsheet, ListChecks, Palette, PackageSearch, PackageX, RefreshCw, Search, Sparkles, Store, X } from "lucide-react";
import { api } from "../lib/api";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { loadUserColumns, saveUserColumns } from "../lib/columnPrefs";
import {
  PRODUCT_TABLE_HEADER_CELL,
  PRODUCT_TABLE_HEADER_PILL,
  ProductTablePagination,
} from "./ProductTableChrome";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import PageSkeleton from "./ui/PageSkeleton";
import { SkTable } from "./ui/SkeletonPrimitives";
import { ViewSwitch } from "./task_management/ui";
import VerifiedSourcesHealth from "./VerifiedSourcesHealth";
import MissingItemsHealth from "./MissingItemsHealth";

export type MissingItemStatus = "not_carried" | "missing_colors" | "out_of_stock";

export interface MissingItem {
  id: number;
  vendor: string;
  style_number: string;
  title: string | null;
  competitor_name: string | null;
  source_url: string | null;
  competitor_url: string | null;
  status: MissingItemStatus;
  raw_status: string | null;
  missing_colors: string[];
  all_colors: string[];
  competitor_price: number | null;
  tdo_price: number | null;
  sheet_name: string | null;
  first_seen_at: string | null;
  /* The merchandiser's columns from the sheet itself — read-only here. */
  sheet_note: string | null;
  sheet_action_at: string | null;
  sheet_done: string | null;
  is_resolved: boolean;
  notes: string | null;
}

export interface MissingStats {
  actionable_total: number;
  total_missing_styles: number;
  missing_color_variants: number;
  out_of_stock: number;
  styles_with_missing_colors: number;
  active_vendors: number;
  resolved: number;
  last_synced_at: string | null;
}

export interface VendorRow { vendor: string; total: number }

export interface SourceRow {
  vendor: string;
  tdo_listings: number | null;
  source_1: string | null;
  source_2: string | null;
  is_tracked: boolean;
}

export interface SyncRun {
  started_at: string | null;
  finished_at: string | null;
  outcome: "complete" | "partial" | "failed" | string;
  tabs_completed: string[];
  tabs_skipped: { tab: string; reason: string }[];
}

const PAGE_SIZE = 50;

/* The table's columns, in order. `sort` is the backend's whitelist key; a
   column without one is not sortable (a colour list has no natural order). */
type ColumnKey =
  | "style" | "vendor" | "competitor" | "status"
  | "colors" | "pricing" | "sheet_action" | "detail";

const COLUMNS: { key: ColumnKey; label: string; sort?: string; always?: boolean; width: string }[] = [
  { key: "style", label: "Style", sort: "style", always: true, width: "min-w-[150px]" },
  { key: "vendor", label: "Vendor", sort: "vendor", width: "min-w-[130px]" },
  { key: "competitor", label: "Competitor", sort: "competitor", width: "min-w-[150px]" },
  { key: "status", label: "Status", sort: "status", width: "min-w-[120px]" },
  { key: "colors", label: "Missing Colors", width: "min-w-[180px]" },
  { key: "pricing", label: "Pricing", sort: "competitor_price", width: "min-w-[110px]" },
  { key: "sheet_action", label: "Sheet Action", width: "min-w-[170px]" },
  { key: "detail", label: "Detail", always: true, width: "min-w-[90px]" },
];

const DEFAULT_COLUMNS: Record<ColumnKey, boolean> = {
  style: true, vendor: true, competitor: true, status: true,
  colors: true, pricing: true, sheet_action: true, detail: true,
};

type SortState = { by: string; dir: "asc" | "desc" } | null;

/* The app's pill: rounded-full, hairline border, 10px bold uppercase with wide
   tracking. Same shape used by the Designer overview, Google Listing Health and
   the Task Tracker badges, so a header here reads as part of the same system. */
const PILL = "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider whitespace-nowrap";
const PILL_IDLE = "border-dark-border bg-dark-bg3 text-dark-text3";
const PILL_SECTION = "border-indigo-500/30 bg-indigo-500/10 text-indigo-300";

/* Colour coding follows the Products drawer: red "we do not have it at all",
   amber "a variation needs adding", sky "carried but not sellable today". */
const STATUS_META: Record<MissingItemStatus, { label: string; chip: string; dot: string }> = {
  not_carried: {
    label: "Not Carried",
    chip: "bg-red-500/20 text-red-400 border-red-500/30",
    dot: "bg-red-400",
  },
  missing_colors: {
    label: "Missing Colors",
    chip: "bg-amber-500/20 text-amber-400 border-amber-500/30",
    dot: "bg-amber-400",
  },
  out_of_stock: {
    label: "Out of Stock",
    chip: "bg-sky-500/20 text-sky-400 border-sky-500/30",
    dot: "bg-sky-400",
  },
};

/* An unrecognised status must render, not crash the row. */
const UNKNOWN_META = {
  label: "Unknown",
  chip: "bg-dark-bg3 text-dark-text3 border-dark-border",
  dot: "bg-dark-text3",
};
const metaFor = (s: string) => STATUS_META[s as MissingItemStatus] ?? UNKNOWN_META;

/* "All Problems" is the two the walkthrough named. Out of Stock is a CARRY
   status, so it is reachable on its own but never part of the default. */
const STATUS_FILTERS: { key: string; label: string }[] = [
  { key: "", label: "All Problems" },
  { key: "not_carried", label: "Not Carried" },
  { key: "missing_colors", label: "Missing Colors" },
  { key: "out_of_stock", label: "Out of Stock" },
];

const money = (v: number | null) =>
  v === null || v === undefined ? "—" : `$${v.toFixed(2)}`;

const fmtDate = (iso: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
};

const asArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

interface MissingItemsTabProps {
  canViewDetails?: boolean;
  canSync?: boolean;
  canResolve?: boolean;
  canViewSources?: boolean;
  canViewItems?: boolean;
  canExport?: boolean;
  canManageColumns?: boolean;
  sourceKey?: string | number;
}

export default function MissingItemsTab({ canViewDetails = true, canSync = true, canResolve = true, canViewSources = true, canViewItems = true, canExport = true, canManageColumns = true, sourceKey }: MissingItemsTabProps = {}) {
  const [requestedSubTab, setSubTab] = useState<"gaps" | "sources">("gaps");
  const allowedSubTabs = (["gaps", "sources"] as const).filter(tab => tab === "gaps" ? canViewItems : canViewSources);
  const subTab = allowedSubTabs.includes(requestedSubTab) ? requestedSubTab : allowedSubTabs[0];
  const [view, setView] = useState<"health" | "classic">("health");
  const mountedRef = useRef(false);
  const sourceScope = useMemo(() => ({}), [sourceKey]);
  const [displayScope, setDisplayScope] = useState(sourceScope);
  const permissions = {
    items: canViewItems, sources: canViewSources, read: canViewItems || canViewSources,
    details: canViewDetails && canViewItems, resolve: canResolve && canViewDetails && canViewItems,
    sync: canSync, export: canExport && canViewItems, columns: canManageColumns
  };
  const scopesRef = useRef<Record<string, { allowed: boolean; source: object }>>({});
  const scopes: typeof scopesRef.current = {};
  for (const [name, allowed] of Object.entries(permissions)) {
    const previous = scopesRef.current[name];
    scopes[name] = previous?.allowed === allowed && previous.source === sourceScope ? previous : { allowed, source: sourceScope };
  }
  scopesRef.current = scopes;
  const beginAction = (name: keyof typeof permissions) => {
    const scope = scopes[name];
    return () => mountedRef.current && scope.allowed && scopesRef.current[name] === scope;
  };
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  const [items, setItems] = useState<MissingItem[]>([]);
  const [stats, setStats] = useState<MissingStats | null>(null);
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [competitors, setCompetitors] = useState<string[]>([]);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [lastRun, setLastRun] = useState<SyncRun | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<MissingItem | null>(null);
  const detailScope = useMemo(() => ({ id: detail?.id, subTab }), [sourceScope, detail?.id, subTab]);
  const detailScopeRef = useRef(detailScope);
  detailScopeRef.current = detailScope;

  const [loading, setLoading] = useState(true);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (!canViewDetails || !canViewItems || subTab !== "gaps") setDetail(null);
    if (!canViewItems) { setItems([]); setStats(null); setVendors([]); setCompetitors([]); setTotal(0); setLoading(false); }
    if (!canViewSources) {
      setSubTab("gaps");
      setSources([]);
      setSourcesLoaded(false);
      setSourcesLoading(false);
    }
    if (!canSync) setSyncing(false);
  }, [canViewDetails, canViewSources, canViewItems, canSync, subTab]);

  /* One banner per concern. A sources failure used to overwrite a list failure
     and vice versa, so whichever landed last was the only one you saw. */
  const [listError, setListError] = useState("");
  const [sourcesError, setSourcesError] = useState("");
  const [syncError, setSyncError] = useState("");

  const [search, setSearch] = useUserPreferenceState("missingItems.search", "");
  const [vendor, setVendor] = useUserPreferenceState("missingItems.vendor", "");
  const [status, setStatus] = useUserPreferenceState("missingItems.status", "");
  const [competitor, setCompetitor] = useUserPreferenceState("missingItems.competitor", "");
  const [newOnly, setNewOnly] = useUserPreferenceState("missingItems.newOnly", false);
  const [includeResolved, setIncludeResolved] = useUserPreferenceState("missingItems.includeResolved", false);
  const [sourceSearch, setSourceSearch] = useState("");
  const [sourcePage, setSourcePage] = useState(1);
  const [sourcePageSize, setSourcePageSize] = useState(50);
  const [sort, setSort] = useState<SortState>(null);
  const [actionsPortalEl, setActionsPortalEl] = useState<HTMLElement | null>(null);
  const sectionToolbar = useContext(OrdersToolbarContext);
  useEffect(() => {
    setActionsPortalEl(sectionToolbar ? sectionToolbar.target : document.getElementById("missing-items-actions-slot"));
  }, [sectionToolbar]);

  /* Column choices are per user and survive a refresh, the same helper the
     other Listing Maintenance tables use. */
  const [visibleColumns, setVisibleColumns] = useState<Record<ColumnKey, boolean>>(() => ({
    ...DEFAULT_COLUMNS,
    ...loadUserColumns<Partial<Record<ColumnKey, boolean>>>("missingItems.visibleColumns", {}),
  }));
  useEffect(() => {
    if (displayScope === sourceScope && beginAction("columns")()) saveUserColumns("missingItems.visibleColumns", visibleColumns);
  }, [visibleColumns, scopes.columns, displayScope, sourceScope]);

  useEffect(() => {
    setDisplayScope(sourceScope);
    setItems([]); setStats(null); setVendors([]); setCompetitors([]); setSources([]); setLastRun(null); setTotal(0);
    setDetail(null); setSourcesLoaded(false); setSourcesLoading(false); setSyncing(false);
    setListError(""); setSourcesError(""); setSyncError("");
    setVisibleColumns({ ...DEFAULT_COLUMNS, ...loadUserColumns<Partial<Record<ColumnKey, boolean>>>("missingItems.visibleColumns", {}) });
  }, [sourceScope]);

  const shownColumns = useMemo(
    () => COLUMNS.filter(c => c.always || visibleColumns[c.key]),
    [visibleColumns],
  );

  const toggleSort = (col: string) => {
    setSort(prev =>
      !prev || prev.by !== col
        ? { by: col, dir: "asc" }
        : prev.dir === "asc"
          ? { by: col, dir: "desc" }
          : null,          // third click clears back to the default order
    );
  };

  /* One request per pause, not one per keystroke, across a table this size. */
  const [debounced, setDebounced] = useState(search);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(id);
  }, [search]);

  useEffect(() => { setPage(1); }, [debounced, vendor, status, competitor, newOnly, includeResolved, sort]);

  const newSince = useMemo(() => {
    if (!newOnly) return undefined;
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString();
  }, [newOnly]);

  /* Filter changes fire faster than the network answers. Without a token the
     reply to "Jov" can land after the reply to "Jovani" and repaint the older
     result over the newer one. */
  const reqSeq = useRef(0);

  const loadList = useCallback(async () => {
    const canContinue = beginAction("items");
    if (!canContinue()) return;
    const token = ++reqSeq.current;
    setLoading(true);
    setListError("");
    try {
      const res = await api.missingItems.list({
        page,
        page_size: PAGE_SIZE,
        search: debounced.trim() || undefined,
        vendor: vendor || undefined,
        competitor: competitor || undefined,
        status: status || undefined,
        include_resolved: includeResolved || undefined,
        new_since: newSince,
        sort_by: sort?.by,
        sort_dir: sort?.dir,
      }) as { items: MissingItem[]; total: number };
      if (!canContinue() || token !== reqSeq.current) return;   // a newer request already answered
      setItems(Array.isArray(res?.items) ? res.items : []);
      setTotal(Number(res?.total) || 0);
    } catch (e: any) {
      if (!canContinue() || token !== reqSeq.current) return;
      setListError(e?.message || "Could not load missing items.");
      setItems([]);
      setTotal(0);
    } finally {
      if (canContinue() && token === reqSeq.current) setLoading(false);
    }
  }, [debounced, vendor, competitor, status, includeResolved, newSince, sort, page, scopes.items]);

  /* Stats and the dropdowns do not depend on the filters, so they load once
     rather than three times per keystroke pause. */
  const loadSummary = useCallback(async () => {
    const canContinue = beginAction("items");
    if (!canContinue()) return;
    try {
      const [s, v] = await Promise.all([
        api.missingItems.stats() as Promise<MissingStats>,
        api.missingItems.vendors() as Promise<{ vendors: VendorRow[]; competitors: string[] }>,
      ]);
      if (!canContinue()) return;
      setStats(s);
      setVendors(Array.isArray(v?.vendors) ? v.vendors : []);
      setCompetitors(Array.isArray(v?.competitors) ? v.competitors : []);
    } catch {
      /* The list banner already reports the outage. Cards fall back to "—":
         a failed read must not be displayed as a confident zero. */
      if (canContinue()) setStats(null);
    }
  }, [scopes.items]);

  const loadSources = useCallback(async () => {
    const canContinue = beginAction("sources");
    if (!canContinue()) return;
    setSourcesLoading(true);
    setSourcesError("");
    try {
      const r = await api.missingItems.sources() as
        { sources: SourceRow[]; last_run: SyncRun | null };
      if (!canContinue()) return;
      setSources(Array.isArray(r?.sources) ? r.sources : []);
      setLastRun(r?.last_run ?? null);
      setSourcesLoaded(true);
    } catch (e: any) {
      if (!canContinue()) return;
      setSourcesError(e?.message || "Could not load the verified-sources registry.");
      setSourcesLoaded(true);
    } finally {
      if (canContinue()) setSourcesLoading(false);
    }
  }, [scopes.sources]);

  const loadSyncState = useCallback(async () => {
    const canContinue = beginAction("read");
    if (!canContinue()) return;
    try {
      const r = await api.missingItems.syncState() as { last_run: SyncRun | null };
      if (canContinue()) setLastRun(r?.last_run ?? null);
    } catch {
      /* The list banner already covers an outage. */
    }
  }, [scopes.read]);

  useEffect(() => { loadList(); }, [loadList]);
  useEffect(() => { loadSummary(); }, [loadSummary]);
  /* Without this the "last sync was partial" warning only appeared once you
     opened Verified Sources, which is the one place you were least likely to
     look for it. */
  useEffect(() => { loadSyncState(); }, [loadSyncState]);

  /* Gated on an explicit flag, not on sources.length — an empty registry is a
     valid answer and must show an empty state, not spin forever. */
  useEffect(() => {
    if (canViewSources && subTab === "sources" && !sourcesLoaded && !sourcesLoading) loadSources();
  }, [subTab, sourcesLoaded, sourcesLoading, loadSources, canViewSources]);

  /* Hiding rows or a sync can shrink the result past the page you are on. */
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadList(), loadSummary(), loadSyncState()]);
  }, [loadList, loadSummary, loadSyncState]);

  const runSync = async () => {
    const canContinue = beginAction("sync");
    if (!canContinue()) return;
    setSyncing(true);
    setSyncError("");
    try {
      await api.missingItems.sync();
      if (!canContinue()) return;
      setSourcesLoaded(false);
      await refreshAll();
    } catch (e: any) {
      if (canContinue()) setSyncError(e?.message || "Sync failed — the tracker sheet may be unreachable.");
    } finally {
      if (canContinue()) setSyncing(false);
    }
  };

  /* Hides a row from the queue. It writes nothing to Shopify or to the sheet,
     which is exactly why it is not called "mark as listed". */
  const setHidden = async (item: MissingItem, hidden: boolean) => {
    const allowed = beginAction("resolve");
    const canContinue = () => allowed() && detailScopeRef.current === detailScope && detailScope.id === item.id && detailScope.subTab === "gaps";
    if (!canContinue()) return;
    if (hidden && !window.confirm(
      `Hide ${item.style_number} from the Missing list?\n\n` +
      "This only removes it from this queue. It does NOT create a listing, add a " +
      "colour variation, or change the Google Sheet. The monthly sync will bring " +
      "it back if the gap is still there."
    )) return;
    if (!canContinue()) return;
    try {
      await api.missingItems.resolve(item.id, { is_resolved: hidden });
      if (!canContinue()) return;
      setDetail(null);
      await refreshAll();
    } catch (e: any) {
      if (canContinue()) setListError(e?.message || "Could not update that row.");
    }
  };

  const hasFilters = Boolean(search || vendor || status || competitor || newOnly || includeResolved);
  const clearAll = () => {
    setSearch(""); setVendor(""); setStatus("");
    setCompetitor(""); setNewOnly(false); setIncludeResolved(false);
  };

  /* A cell beginning with = + - @ is a formula to Excel and Sheets, so a value
     copied from a hostile source would execute when the file is opened. */
  const csvCell = (v: unknown) => {
    const raw = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };

  const exportCsv = () => {
    if (!beginAction("export")()) return;
    const head = ["Vendor", "Style", "Title", "Competitor", "Status", "Missing Colors",
      "Competitor Price", "TDO Price", "Competitor URL", "TDO URL",
      "Sheet Note", "Sheet Done"];
    /* The export deliberately carries every field, not just the visible
       columns: hiding a column is a reading preference, not a filter. */
    const body = items.map(i => [
      i.vendor, i.style_number, i.title ?? "", i.competitor_name ?? "",
      metaFor(i.status).label, asArray(i.missing_colors).join(", "),
      i.competitor_price ?? "", i.tdo_price ?? "", i.competitor_url ?? "", i.source_url ?? "",
      i.sheet_note ?? "", i.sheet_done ?? "",
    ].map(csvCell).join(","));
    const blob = new Blob([[head.map(csvCell).join(","), ...body].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `missing-items-page${page}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredSources = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    return q ? sources.filter(s => s.vendor.toLowerCase().includes(q)) : sources;
  }, [sources, sourceSearch]);
  const sourceTotalPages = Math.max(1, Math.ceil(filteredSources.length / sourcePageSize));
  const pagedSources = useMemo(
    () => filteredSources.slice((sourcePage - 1) * sourcePageSize, sourcePage * sourcePageSize),
    [filteredSources, sourcePage, sourcePageSize],
  );
  useEffect(() => { setSourcePage(1); }, [sourceSearch, sourcePageSize]);
  useEffect(() => {
    if (sourcePage > sourceTotalPages) setSourcePage(sourceTotalPages);
  }, [sourcePage, sourceTotalPages]);

  const trackedSourceCount = useMemo(
    () => sources.filter(source => source.is_tracked).length,
    [sources],
  );

  const safeSourceHref = (value: string | null | undefined): string | null => {
    if (!value?.trim()) return null;
    try {
      const parsed = new URL(value.trim());
      return parsed.protocol === "http:" || parsed.protocol === "https:"
        ? parsed.toString()
        : null;
    } catch {
      return null;
    }
  };

  const staleWarning = lastRun && lastRun.outcome !== "complete";

  const initialLoading = displayScope !== sourceScope;
  const renderContent = () => {
    if (initialLoading) return null;

    const healthOn = view === "health" && subTab === "gaps";
    const sourcesHealthOn = view === "health" && subTab === "sources";
    const hubOn = healthOn || sourcesHealthOn;
    const viewSwitch = null;
    const healthActions = (
      <>
        {viewSwitch}
        <button type="button" className="tm-btn" onClick={exportCsv} disabled={!canExport || !canViewItems || !items.length}
          title="Export page (CSV)" aria-label="Export page (CSV)"><Download size={14} /></button>
      </>
    );
    const actionButtons = (
      <FilterToolbar updatedAt={stats?.last_synced_at}
        columns={<ColumnVisibilityMenu menu="missing-items" columns={COLUMNS.filter(column => !column.always)} disabled={!canManageColumns} isVisible={key => Boolean(visibleColumns[key])} onToggle={key => { if (beginAction("columns")()) setVisibleColumns(prev => ({ ...prev, [key]: !prev[key] })); }} onReset={() => { if (beginAction("columns")()) setVisibleColumns({ ...DEFAULT_COLUMNS }); }} />}
        exportAction={<button
          type="button"
          onClick={exportCsv}
          disabled={!canExport || !canViewItems || !items.length}
          title="Exports the rows currently on screen (this page only)"
          className="btn-secondary inline-flex h-8 min-w-[112px] flex-row items-center justify-center gap-1.5 whitespace-nowrap px-2.5 text-[11px] disabled:opacity-40"
        >
          <Download size={12} /> Export Page
        </button>}
        refresh={{ onRefresh: runSync, refreshing: syncing, disabled: !canSync, label: "Sync Sheet", busyLabel: "Syncing…" }}
      />
    );

    return (
      <div className="w-full space-y-4">
        {!hubOn && (actionsPortalEl ? createPortal(actionButtons, actionsPortalEl) : actionButtons)}
        {!hubOn && canViewItems && <div className="flex justify-end">{viewSwitch}</div>}

        {[
          { key: "list", msg: listError },
          { key: "sync", msg: syncError },
          { key: "sources", msg: sourcesError },
        ].filter(e => e.msg).map(e => (
          <div key={e.key} className="flex w-full items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{e.msg}</span>
          </div>
        ))}

        {staleWarning && (
          <div className="flex w-full items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              Last sync was <strong>{lastRun?.outcome}</strong>
              {lastRun?.tabs_skipped?.length
                ? ` — ${lastRun.tabs_skipped.length} tab(s) could not be read: ${lastRun.tabs_skipped.map(t => t.tab).join(", ")}. Those vendors are showing their previous data.`
                : "."}
            </span>
          </div>
        )}

        {/* Sub-tabs ───────────────────────────────────────────────────────── */}
        <div
          role="tablist"
          aria-label="Missing items views"
          className="flex w-full gap-1 overflow-x-auto border-b border-dark-border"
        >
          {([
            { key: "gaps", label: "Missing Items" },
            { key: "sources", label: "Verified Sources" },
          ] as const).filter(t => t.key === "sources" ? canViewSources : canViewItems).map(t => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={subTab === t.key}
              onClick={() => { if (beginAction(t.key === "sources" ? "sources" : "items")()) setSubTab(t.key); }}
              className={`shrink-0 whitespace-nowrap px-4 py-2 text-xs font-medium rounded-t-lg transition-colors border-t border-x border-transparent ${subTab === t.key
                  ? "bg-dark-bg2 text-dark-text border-dark-border border-b-dark-bg2 -mb-px"
                  : "text-dark-text3 hover:text-dark-text2"
                }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {!subTab ? <p className="text-xs text-dark-text3">No missing-item views are available with your current access.</p> : subTab === "gaps" ? (
          <>
            {/* Stat cards — the Listing Manager metric card, same anatomy */}
            {!healthOn && <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {[
                { label: "Not Carried", value: stats?.total_missing_styles, icon: PackageX, color: "text-red-300", border: "border-red-500" },
                { label: "Missing Colours", value: stats?.missing_color_variants, icon: Palette, color: "text-amber-300", border: "border-amber-500" },
                { label: "Out of Stock", value: stats?.out_of_stock, icon: PackageSearch, color: "text-sky-300", border: "border-sky-500" },
                { label: "Vendors Tracked", value: stats?.active_vendors, icon: Store, color: "text-indigo-300", border: "border-indigo-500" },
                { label: "Hidden / Handled", value: stats?.resolved, icon: CheckCircle, color: "text-emerald-300", border: "border-emerald-500" },
              ].map(metric => (
                <div key={metric.label} className={`card border-t-[3px] ${metric.border}`}>
                  <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                    <metric.icon size={13} className={metric.color} />
                    {metric.label}
                  </div>
                  <div className={`text-2xl font-black tabular-nums ${metric.color}`}>
                    {metric.value === undefined || metric.value === null
                      ? "—"
                      : Number(metric.value).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>}

            {healthOn && (
              <MissingItemsHealth rows={items} stats={stats} total={total}
                onOpen={row => { if (beginAction("details")()) setDetail(row); }}
                fetchedAt={stats?.last_synced_at ?? null} refreshing={syncing} onRefresh={runSync} headerActions={healthActions} />
            )}

            {/* Filters — same controls and idiom as the other tabs here */}
            <div className="tdo-query-controls flex w-full items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                {!healthOn && <div className="relative">
                  <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                  <input
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder="Search style / title / colour..."
                    aria-label="Search missing items"
                    className="input-field h-9 w-52 pl-7 text-xs"
                  />
                </div>}

                <CustomDropdown appearance="input" ariaLabel="Filter by vendor" value={vendor} onChange={setVendor}
                  className="min-w-[190px]" options={[{ value: "", label: "All Vendors" }, ...vendors.map(v => ({ value: v.vendor, label: `${v.vendor} (${v.total})` }))]} portal searchable />
                <CustomDropdown appearance="input" ariaLabel="Filter by competitor" value={competitor} onChange={setCompetitor}
                  className="min-w-[170px]" options={[{ value: "", label: "All Competitors" }, ...competitors.map(value => ({ value, label: value }))]} portal searchable />

                {!healthOn && <div className="flex flex-wrap gap-1">
                  {STATUS_FILTERS.map(f => (
                    <button
                      key={f.key || "all"}
                      type="button"
                      aria-pressed={status === f.key}
                      onClick={() => setStatus(f.key)}
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${status === f.key
                          ? "bg-indigo-600 text-white"
                          : "bg-dark-bg3 text-dark-text3 hover:text-dark-text"
                        }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>}

                <button
                  type="button"
                  aria-pressed={newOnly}
                  onClick={() => setNewOnly(!newOnly)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${newOnly
                      ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                      : "bg-dark-bg3 text-dark-text3 border border-transparent hover:text-dark-text"
                    }`}
                  title="Gaps first seen in the last 30 days"
                >
                  <Sparkles size={12} /> New (30d)
                </button>

                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-dark-text3">
                  <input
                    type="checkbox"
                    checked={includeResolved}
                    onChange={e => setIncludeResolved(e.target.checked)}
                    className="h-3 w-3 rounded border-dark-border bg-dark-bg3 text-indigo-500 focus:ring-0 focus:ring-offset-0"
                  />
                  Show hidden
                </label>

                {hasFilters && (
                  <button
                    type="button"
                    onClick={clearAll}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-dark-text3 hover:text-dark-text"
                  >
                    <X size={12} /> Clear all
                  </button>
                )}
              </div>

              <div className="text-[11px] text-dark-text3 tabular-nums">
                {total.toLocaleString()} gap{total === 1 ? "" : "s"}
              </div>
            </div>

            {healthOn ? (
              <div className="card w-full overflow-hidden p-0">
                <ProductTablePagination page={page} totalPages={totalPages} pageSize={PAGE_SIZE} totalCount={total} noun="gaps" onPageChange={setPage} />
              </div>
            ) : (
            <div className="card flex max-h-[calc(100vh-270px)] w-full flex-col overflow-hidden p-0">
              <div className="min-h-0 w-full flex-1 overflow-auto">
                <PageLoadingBoundary
                  loading={loading && items.length === 0}
                  error={Boolean(listError)}
                  compact
                  skeleton={
                    <PageSkeleton name="missing catalog items">
                      <SkTable
                        columns={shownColumns.map(column => ({
                          key: column.key,
                          label: column.label,
                          kind: column.key === "status" ? "pill" : column.key === "style" ? "sku" : column.key === "pricing" ? "number" : "text",
                          width: Number(column.width.match(/\d+/)?.[0]) || 150,
                        }))}
                        rows={6}
                        rowHeight={56}
                      />
                    </PageSkeleton>
                  }
                >
                  <ColorableTable id="MissingItemsTab-1"><table className="w-full min-w-[900px] text-xs [&_th]:text-center [&_td]:text-center [&_td]:align-middle">
                    <thead className="sticky top-0 z-10 bg-dark-bg2">
                      <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                        {shownColumns.map(col => (
                          <th
                            key={col.key}
                            scope="col"
                            aria-sort={
                              sort && col.sort === sort.by
                                ? sort.dir === "asc" ? "ascending" : "descending"
                                : "none"
                            }
                            className={`${PRODUCT_TABLE_HEADER_CELL} ${col.width}`}
                          >
                            {col.sort ? (
                              <button
                                type="button"
                                onClick={() => toggleSort(col.sort!)}
                                title={`Sort by ${col.label}`}
                                className={`${PRODUCT_TABLE_HEADER_PILL} cursor-pointer transition-colors hover:bg-indigo-500/20 ${sort?.by === col.sort ? "border-indigo-400/50 bg-indigo-500/20" : ""
                                  }`}
                              >
                                <span>{col.label}</span>
                                {sort?.by === col.sort
                                  ? (sort.dir === "asc" ? <ChevronUp size={10} /> : <ChevronDown size={10} />)
                                  : <ChevronsUpDown size={10} className="opacity-40" />}
                              </button>
                            ) : (
                              <span className={PRODUCT_TABLE_HEADER_PILL}>{col.label}</span>
                            )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {loading && items.length === 0 ? null : items.length === 0 ? (
                        <tr>
                          <td colSpan={shownColumns.length} className="px-3 py-12 text-center text-xs text-dark-text3">
                            {listError
                              ? "Could not load — see the error above."
                              : total === 0 && !hasFilters
                                ? "Nothing synced yet — press Sync Sheet."
                                : "No gaps match the current filters."}
                          </td>
                        </tr>
                      ) : (
                        items.map(item => {
                          const meta = metaFor(item.status);
                          const colours = asArray(item.missing_colors);
                          return (
                            <tr
                              key={item.id}
                              tabIndex={canViewDetails ? 0 : -1}
                              role="button"
                              aria-label={`Open details for style ${item.style_number}`}
                              aria-disabled={!canViewDetails}
                              onClick={() => { if (beginAction("details")()) setDetail(item); }}
                              onKeyDown={e => {
                                if (beginAction("details")() && (e.key === "Enter" || e.key === " ")) {
                                  e.preventDefault();
                                  setDetail(item);
                                }
                              }}
                              className="group/row h-[52px] cursor-pointer border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 focus:bg-dark-bg3/60 focus:outline-none focus-visible:ring-1 focus-visible:ring-indigo-500"
                            >
                              {shownColumns.map(col => {
                                switch (col.key) {
                                  case "style":
                                    return (
                                      <td key={col.key} className="px-2 py-2">
                                        <div className="text-xs font-black tracking-tight text-dark-text">{item.style_number}</div>
                                        <div className="mx-auto max-w-[220px] truncate text-[10px] font-medium text-dark-text3" title={item.title ?? ""}>
                                          {item.title || "—"}
                                        </div>
                                      </td>
                                    );
                                  case "vendor":
                                    return (
                                      <td key={col.key} className="px-2 py-2">
                                        <span className="inline-flex items-center rounded-lg border border-dark-border bg-dark-bg3 px-2.5 py-1 text-[11px] font-bold text-dark-text2">
                                          {item.vendor}
                                        </span>
                                      </td>
                                    );
                                  case "competitor":
                                    return (
                                      <td key={col.key} className="px-2 py-2">
                                        {item.competitor_url ? (
                                          <a
                                            href={item.competitor_url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            onClick={e => e.stopPropagation()}
                                            title={item.competitor_url}
                                            aria-label={`Open competitor listing for ${item.style_number}`}
                                            className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-2.5 py-1 text-[11px] font-bold text-dark-text2 transition-colors hover:border-indigo-500/50 hover:text-indigo-300"
                                          >
                                            <Store size={12} className="shrink-0 text-dark-text3" />
                                            <span className="truncate">{item.competitor_name || "—"}</span>
                                            <ExternalLink size={11} className="shrink-0 text-indigo-400" />
                                          </a>
                                        ) : (
                                          <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-2.5 py-1 text-[11px] font-bold text-dark-text2">
                                            <Store size={12} className="shrink-0 text-dark-text3" />
                                            <span className="truncate">{item.competitor_name || "—"}</span>
                                          </span>
                                        )}
                                      </td>
                                    );
                                  case "status":
                                    return (
                                      <td key={col.key} className="px-2 py-2">
                                        <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[10px] font-bold ${meta.chip}`}>
                                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`} />
                                          {meta.label}
                                        </span>
                                      </td>
                                    );
                                  case "colors":
                                    return (
                                      <td key={col.key} className="px-2 py-2">
                                        <div className="mx-auto flex max-w-[220px] flex-wrap justify-center gap-1">
                                          {colours.length === 0 ? (
                                            <span className="text-dark-text3">—</span>
                                          ) : (
                                            <>
                                              {colours.slice(0, 3).map(c => (
                                                <span key={c} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-0.5 text-[10px] font-semibold text-dark-text2">
                                                  {c}
                                                </span>
                                              ))}
                                              {colours.length > 3 && (
                                                <span
                                                  title={colours.slice(3).join(", ")}
                                                  className="rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] font-bold text-dark-text3"
                                                >
                                                  +{colours.length - 3}
                                                </span>
                                              )}
                                            </>
                                          )}
                                        </div>
                                      </td>
                                    );
                                  case "pricing":
                                    return (
                                      <td key={col.key} className="px-2 py-2">
                                        <div className="inline-flex flex-col gap-0.5 tabular-nums">
                                          <span className="text-[11px] font-black text-dark-text">
                                            <span className="mr-1 font-bold text-dark-text3">Comp</span>
                                            {money(item.competitor_price)}
                                          </span>
                                          <span className="text-[10px] font-semibold text-dark-text3">
                                            <span className="mr-1">TDO</span>
                                            {money(item.tdo_price)}
                                          </span>
                                        </div>
                                      </td>
                                    );
                                  case "sheet_action":
                                    return (
                                      <td key={col.key} className="px-2 py-2">
                                        {item.sheet_done ? (
                                          <span
                                            title={item.sheet_note || item.sheet_done || ""}
                                            className="inline-flex max-w-full items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/20 px-2.5 py-1 text-[10px] font-bold text-emerald-400"
                                          >
                                            <Check size={10} className="shrink-0" />
                                            <span className="truncate">{item.sheet_done}</span>
                                          </span>
                                        ) : item.sheet_note ? (
                                          <span
                                            className="mx-auto block max-w-[200px] truncate text-[10px] text-dark-text3"
                                            title={item.sheet_note}
                                          >
                                            {item.sheet_note}
                                          </span>
                                        ) : (
                                          <span className="text-dark-text3">—</span>
                                        )}
                                      </td>
                                    );
                                  default:
                                    return (
                                      <td key={col.key} className="px-2 py-2">
                                        <span className="inline-flex items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1 text-[11px] font-bold text-indigo-300 transition-colors group-hover/row:border-indigo-500 group-hover/row:bg-indigo-600 group-hover/row:text-white">
                                          View
                                        </span>
                                      </td>
                                    );
                                }
                              })}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table></ColorableTable>
                </PageLoadingBoundary>
              </div>

              <ProductTablePagination
                page={page}
                totalPages={totalPages}
                pageSize={PAGE_SIZE}
                totalCount={total}
                noun="gaps"
                onPageChange={setPage}
              />
            </div>
            )}
          </>
        ) : (
          sourcesHealthOn ? (
            <VerifiedSourcesHealth sources={sources} refreshing={sourcesLoading} onRefresh={() => void loadSources()} headerActions={viewSwitch} />
          ) :
          /* Verified Sources — the vendor -> two-sources registry ──────────── */
          <div className="w-full space-y-4" aria-label="Verified sources registry">
            <div className="flex w-full flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-dark-border dark:bg-dark-bg2 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative w-full sm:max-w-sm">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-dark-text3"
                />
                <input
                  value={sourceSearch}
                  onChange={e => setSourceSearch(e.target.value)}
                  placeholder="Search vendor..."
                  aria-label="Search vendors"
                  className="input-field h-9 w-full pl-9 pr-9 text-xs"
                />
                {sourceSearch && (
                  <button
                    type="button"
                    onClick={() => setSourceSearch("")}
                    aria-label="Clear vendor search"
                    className="absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold tabular-nums" aria-live="polite">
                <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2">
                  {filteredSources.length.toLocaleString()} shown
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  {trackedSourceCount.toLocaleString()} of {sources.length.toLocaleString()} tracked
                </span>
                {sourcesError && sources.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300">
                    <AlertTriangle size={11} /> Showing previously loaded rows
                  </span>
                )}
                {sourcesError && (
                  <button
                    type="button"
                    onClick={loadSources}
                    disabled={sourcesLoading}
                    aria-busy={sourcesLoading}
                    className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-indigo-700 transition-colors hover:border-indigo-300 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
                  >
                    <RefreshCw size={11} className={sourcesLoading ? "animate-spin" : ""} />
                    Retry
                  </button>
                )}
              </div>
            </div>

            <div className="card flex max-h-[calc(100vh-270px)] w-full flex-col overflow-hidden p-0">
              <div className="border-b border-slate-200 bg-slate-50/80 px-4 py-2 text-[10px] font-medium text-slate-500 dark:border-dark-border dark:bg-dark-bg3/40 dark:text-dark-text3 sm:hidden">
                Swipe horizontally to view every source column.
              </div>
              <div className="min-h-0 w-full flex-1 overflow-auto">
                <PageLoadingBoundary
                  loading={sourcesLoading && sources.length === 0}
                  error={Boolean(sourcesError)}
                  compact
                  skeleton={
                    <PageSkeleton name="verified sources">
                      <SkTable
                        columns={[
                          { key: "vendor", label: "Vendor", kind: "text", width: 210 },
                          { key: "listings", label: "Non-Sale Listings", kind: "number", width: 140 },
                          { key: "source1", label: "Source 1", kind: "link", width: 245 },
                          { key: "source2", label: "Source 2", kind: "link", width: 245 },
                          { key: "tracked", label: "Tracked", kind: "pill", width: 120 },
                        ]}
                        rows={6}
                        rowHeight={52}
                      />
                    </PageSkeleton>
                  }
                >
                  <ColorableTable id="MissingItemsTab-2"><table className="w-full min-w-[960px] text-xs">
                    <caption className="sr-only">
                      Verified vendor sources, non-sale listing totals, and tracker availability
                    </caption>
                    <thead className="sticky top-0 z-10 bg-dark-bg2">
                      <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-slate-500 dark:text-dark-text3">
                        {[
                          ["Vendor", "min-w-[210px]", "text-left"],
                          ["Non-Sale Listings", "min-w-[140px]", "text-center"],
                          ["Source 1", "min-w-[245px]", "text-left"],
                          ["Source 2", "min-w-[245px]", "text-left"],
                          ["Tracked", "min-w-[120px]", "text-center"],
                        ].map(([label, width, alignment]) => (
                          <th key={label} scope="col" className={`${PRODUCT_TABLE_HEADER_CELL} ${width} ${alignment}`}>
                            <span className={PRODUCT_TABLE_HEADER_PILL}>{label}</span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sourcesLoading && sources.length === 0 ? null : filteredSources.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-14 text-center">
                            <div className="mx-auto flex max-w-sm flex-col items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-5 py-6 text-slate-500 dark:border-dark-border2 dark:bg-dark-bg3/40 dark:text-dark-text3">
                              <Store size={20} />
                              <span className="text-xs font-bold text-slate-700 dark:text-dark-text2">
                                {sourcesError
                                  ? "Verified sources are unavailable"
                                  : sources.length
                                    ? "No matching vendors"
                                    : "No verified sources yet"}
                              </span>
                              <span className="text-[11px]">
                                {sourcesError
                                  ? "Use Retry above to request the registry again."
                                  : sources.length
                                    ? "Try a different vendor search."
                                    : "The verified-sources registry is currently empty."}
                              </span>
                            </div>
                          </td>
                        </tr>
                      ) : (
                        pagedSources.map((s, rowIndex) => (
                          <tr
                            key={`${s.vendor}-${s.source_1 ?? "source-1-empty"}-${s.source_2 ?? "source-2-empty"}-${rowIndex}`}
                            className="h-[52px] border-b border-dark-border/50 transition-colors last:border-b-0 hover:bg-dark-bg3/50"
                          >
                            <td className="px-2 py-2 text-left align-middle">
                              <span className="inline-flex max-w-[230px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2">
                                <Store size={12} className="shrink-0 text-indigo-500 dark:text-indigo-300" />
                                <span className="truncate" title={s.vendor}>{s.vendor}</span>
                              </span>
                            </td>
                            <td className="px-2 py-2 text-center align-middle">
                              <span className="inline-flex min-w-[72px] items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold tabular-nums text-slate-700 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2">
                                {s.tdo_listings === null || s.tdo_listings === undefined
                                  ? "—" : s.tdo_listings.toLocaleString()}
                              </span>
                            </td>
                            {[s.source_1, s.source_2].map((url, i) => {
                              const href = safeSourceHref(url);
                              const displayUrl = url?.replace(/^https?:\/\/(www\.)?/, "") || "";
                              return (
                                <td key={i} className="px-2 py-2 text-left align-middle">
                                  {href ? (
                                    <a
                                      href={href}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      aria-label={`Open ${s.vendor} source ${i + 1}`}
                                      className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition-colors hover:border-indigo-300 hover:bg-indigo-100 hover:text-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:border-indigo-400/50 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-200"
                                      title={url || undefined}
                                    >
                                      <span className="truncate">{displayUrl}</span>
                                      <ExternalLink size={11} className="shrink-0" />
                                    </a>
                                  ) : url ? (
                                    <span
                                      className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
                                      title="This source is not a valid HTTP(S) URL"
                                    >
                                      <AlertTriangle size={11} className="shrink-0" />
                                      <span className="truncate">{displayUrl}</span>
                                    </span>
                                  ) : (
                                    <span
                                      className="inline-flex min-w-[72px] items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-400 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3"
                                      title={`No source ${i + 1} configured`}
                                    >
                                      —
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                            <td className="px-2 py-2 text-center align-middle">
                              {s.is_tracked ? (
                                <span className="inline-flex min-w-[92px] items-center justify-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Tracked
                                </span>
                              ) : (
                                <span className="inline-flex min-w-[92px] items-center justify-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] font-bold text-slate-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3">
                                  <span className="h-1.5 w-1.5 rounded-full bg-slate-400 dark:bg-dark-text3" /> Not tracked
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table></ColorableTable>
                </PageLoadingBoundary>
              </div>
              <ProductTablePagination
                page={sourcePage}
                totalPages={sourceTotalPages}
                pageSize={sourcePageSize}
                totalCount={filteredSources.length}
                noun="sources"
                pageSizeOptions={[25, 50, 100]}
                onPageChange={setSourcePage}
                onPageSizeChange={setSourcePageSize}
              />
            </div>
          </div>
        )}

        {canViewItems && canViewDetails && subTab === "gaps" && detail && <MissingItemModal item={detail} canResolve={canResolve} onClose={() => setDetail(null)} onHide={setHidden} />}
      </div>
    );
  };

  return (
    <PageLoadingBoundary
      className="!h-auto !flex-none"
      name="Missing Items"
      skeletonKey="product_errors:missing"
      tab={subTab}
      contentOnly
      loading={initialLoading}
      error={false}
    >
      {renderContent()}
    </PageLoadingBoundary>
  );
}

/* ── Detail modal ─────────────────────────────────────────────────────────
   Portaled to document.body so the backdrop and dialog sit above the complete
   application shell, including the sidebar. The default is a centred,
   viewport-constrained Task Tracker-sized panel with a fixed header and
   scrolling body. Header dragging and corner resizing remain available after
   opening, with geometry clamped to the viewport. */
function MissingItemModal({
  item,
  onClose,
  onHide,
  canResolve,
}: {
  item: MissingItem;
  canResolve: boolean;
  onClose: () => void;
  onHide: (item: MissingItem, hidden: boolean) => void;
}) {
  const meta = metaFor(item.status);
  const missingList = asArray(item.missing_colors);
  const allList = asArray(item.all_colors);
  const missing = new Set(missingList.map(c => c.toLowerCase()));
  /* The competitor's range is the only complete list either side has, so the
     matrix is built from theirs and ours is expressed as what is absent. */
  const matrix = allList.length ? allList : missingList;

  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const readSidebarWidth = () => {
    const value = window.getComputedStyle(document.documentElement)
      .getPropertyValue("--tdo-sidebar-w");
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 60;
  };

  /* null = the standard centred size. Once the user moves or resizes it, the
     panel switches to explicit geometry and keeps whatever they chose. */
  const [panel, setPanel] = useState<{ w: number; h: number; x: number; y: number } | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [isSidebarReflowing, setIsSidebarReflowing] = useState(false);
  type ResizeEdge = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
  const dragState = useRef<
    {
      mode: "move" | "resize";
      edge?: ResizeEdge;
      x: number;
      y: number;
      w: number;
      h: number;
      px: number;
      py: number;
    } | null
  >(null);

  useEffect(() => {
    const syncSidebarWidth = () => setSidebarWidth(readSidebarWidth());
    syncSidebarWidth();
    const observer = new MutationObserver(syncSidebarWidth);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setIsSidebarReflowing(true);
    setPanel(current => {
      if (!current) return current;
      const padding = 12;
      const availableWidth = Math.max(160, window.innerWidth - sidebarWidth - padding * 2);
      const availableHeight = Math.max(160, window.innerHeight - padding * 2);
      const w = Math.min(current.w, availableWidth);
      const h = Math.min(current.h, availableHeight);
      return {
        w,
        h,
        x: sidebarWidth + padding + Math.max(0, (availableWidth - w) / 2),
        y: Math.max(padding, Math.min(current.y, window.innerHeight - h - padding)),
      };
    });
    const timer = window.setTimeout(() => setIsSidebarReflowing(false), 200);
    return () => window.clearTimeout(timer);
  }, [sidebarWidth]);

  const startDrag = (event: React.MouseEvent, mode: "move" | "resize", edge?: ResizeEdge) => {
    if (event.button !== 0) return;
    event.preventDefault();
    setIsSidebarReflowing(false);

    // First interaction: freeze the current on-screen box, then move from it.
    const rect = panelRef.current?.getBoundingClientRect();
    const base = panel ?? {
      w: rect?.width ?? 960,
      h: rect?.height ?? window.innerHeight - 48,
      x: rect?.left ?? 24,
      y: rect?.top ?? 24,
    };
    setPanel(base);
    dragState.current = {
      mode, edge, x: base.x, y: base.y, w: base.w, h: base.h,
      px: event.clientX, py: event.clientY,
    };

    const onMove = (moveEvent: MouseEvent) => {
      const d = dragState.current;
      if (!d) return;
      const dx = moveEvent.clientX - d.px;
      const dy = moveEvent.clientY - d.py;
      const padding = 12;
      const leftBoundary = sidebarWidth + padding;
      const availableWidth = Math.max(160, window.innerWidth - sidebarWidth - padding * 2);
      const minWidth = Math.min(420, availableWidth);
      const minHeight = Math.min(280, Math.max(160, window.innerHeight - padding * 2));

      if (d.mode === "move") {
        setPanel({
          w: d.w,
          h: d.h,
          x: Math.max(leftBoundary, Math.min(d.x + dx, window.innerWidth - d.w - padding)),
          y: Math.max(padding, Math.min(d.y + dy, window.innerHeight - d.h - padding)),
        });
        return;
      }

      const activeEdge = d.edge ?? "se";
      let x = d.x;
      let y = d.y;
      let w = d.w;
      let h = d.h;

      if (activeEdge.includes("e")) {
        w = Math.max(minWidth, Math.min(d.w + dx, window.innerWidth - d.x - padding));
      }
      if (activeEdge.includes("s")) {
        h = Math.max(minHeight, Math.min(d.h + dy, window.innerHeight - d.y - padding));
      }
      if (activeEdge.includes("w")) {
        x = Math.max(leftBoundary, Math.min(d.x + dx, d.x + d.w - minWidth));
        w = d.w + (d.x - x);
      }
      if (activeEdge.includes("n")) {
        y = Math.max(padding, Math.min(d.y + dy, d.y + d.h - minHeight));
        h = d.h + (d.y - y);
      }

      setPanel({ x, y, w, h });
    };
    const onUp = () => {
      dragState.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
    };

    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    const keepPanelInsideViewport = () => {
      setPanel(current => {
        if (!current) return current;
        const padding = 12;
        const leftBoundary = sidebarWidth + padding;
        const w = Math.min(
          current.w,
          Math.max(160, window.innerWidth - sidebarWidth - padding * 2),
        );
        const h = Math.min(current.h, Math.max(160, window.innerHeight - padding * 2));
        return {
          w,
          h,
          x: Math.max(leftBoundary, Math.min(current.x, window.innerWidth - w - padding)),
          y: Math.max(padding, Math.min(current.y, window.innerHeight - h - padding)),
        };
      });
    };
    window.addEventListener("resize", keepPanelInsideViewport);
    return () => window.removeEventListener("resize", keepPanelInsideViewport);
  }, [sidebarWidth]);

  /* Match Task Tracker's shell behavior: opening contextual detail work
     collapses the global navigation once; reopening remains a user choice. */
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("collapseSidebar"));
  }, []);

  /* Focus moves in on open and back to where it was on close, and Tab stays
     inside the dialog while it is up. */
  useEffect(() => {
    const restoreTo = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      restoreTo?.focus?.();
    };
  }, [onClose]);

  return createPortal(
    <>
      <div
        className="fixed inset-y-0 right-0 z-[120] bg-black/70 backdrop-blur-sm transition-[left] duration-200 ease-out"
        style={{ left: "var(--tdo-sidebar-w, 60px)" }}
        onClick={onClose}
      />
      <div
        className={`fixed inset-y-0 right-0 z-[121] transition-[left] duration-200 ease-out ${panel ? "" : "flex items-center justify-center p-3 sm:p-6"}`}
        style={{ left: "var(--tdo-sidebar-w, 60px)" }}
        onClick={onClose}
      >
        <div
          className={
            panel
              ? `fixed flex gap-4 ${isSidebarReflowing ? "transition-[left,width,height] duration-200 ease-out" : ""}`
              : "mx-auto flex max-h-[90vh] min-h-0 w-full max-w-5xl flex-col transition-all duration-200 xl:max-w-6xl"
          }
          style={panel ? { left: panel.x, top: panel.y, width: panel.w, height: panel.h } : undefined}
          onClick={e => e.stopPropagation()}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-labelledby="missing-item-modal-title"
            className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl"
          >
            {/* ── Header ─────────────────────────────────────────────── */}
            <div
              onMouseDown={e => {
                // Only the bar itself drags; buttons and links keep working.
                if ((e.target as HTMLElement).closest("button, a, input, select")) return;
                startDrag(e, "move");
              }}
              title="Drag to move"
              className="shrink-0 cursor-move select-none"
            >
              <PopupHeader crumbs="Missing items" title={<h2 id="missing-item-modal-title" className="tm-ttl">{item.vendor} - {item.style_number}</h2>} review={{ kind: "missing_item", label: "Missing item" }} status={<>                  <span className={`${meta.chip} text-[9px] font-bold px-2 py-0.5 rounded-full border`}>
                    ● {meta.label}
                  </span>
                  {item.is_resolved && (
                    <span className="bg-emerald-500/20 text-emerald-400 text-[9px] font-bold px-2 py-0.5 rounded-full">
                      ✓ Hidden
                    </span>
                  )}
</>} actions={<>
                {item.competitor_url && (
                  <a href={item.competitor_url} target="_blank" rel="noreferrer"
                    className="text-[10px] px-2 py-1 rounded-md bg-amber-500/15 text-amber-400 hover:bg-amber-500/25 transition-colors">↗ Competitor</a>
                )}
                {item.source_url && (
                  <a href={item.source_url} target="_blank" rel="noreferrer"
                    className="text-[10px] px-2 py-1 rounded-md bg-indigo-500/15 text-indigo-400 hover:bg-indigo-500/25 transition-colors">↗ Our Listing</a>
                )}
                <button
                  type="button"
                  disabled={!canResolve}
                  onClick={() => canResolve && onHide(item, !item.is_resolved)}
                  title="Removes the row from this queue only. Nothing is listed and the sheet is not changed."
                  className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 border border-emerald-500/30 font-semibold transition-colors"
                >
                  {item.is_resolved ? "Restore to list" : "Hide from list"}
                </button>
                <button
                  ref={closeRef}
                  onClick={onClose}
                  aria-label="Close missing item details"
                  className="text-dark-text3 hover:text-dark-text transition-colors"
                >
                  <X size={18} />
                </button>
</>} />
            </div>

            {/* ── Body ───────────────────────────────────────────────── */}
            <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
              <div className="space-y-6">
                <p className="text-xs text-dark-text3">
                  {item.title || "No title on the sheet"}
                </p>

                {/* Price comparison */}
                <div className="grid w-full grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="rounded-xl border border-amber-500/20 bg-gradient-to-br from-amber-500/10 to-amber-500/5 p-4">
                    <span className={`${PILL} border-amber-500/30 bg-amber-500/15 text-amber-300`}>
                      {item.competitor_name || "Competitor"}
                    </span>
                    <div className="mt-2 text-2xl font-black tabular-nums text-dark-text">
                      {money(item.competitor_price)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-indigo-500/20 bg-gradient-to-br from-indigo-500/10 to-indigo-500/5 p-4">
                    <span className={`${PILL} border-indigo-500/30 bg-indigo-500/15 text-indigo-300`}>
                      The Dress Outlet
                    </span>
                    <div className="mt-2 text-2xl font-black tabular-nums text-dark-text">
                      {money(item.tdo_price)}
                    </div>
                    {!item.source_url && (
                      <div className="mt-1 text-[10px] font-bold text-red-400">Not listed</div>
                    )}
                  </div>
                  <div className="rounded-xl border border-dark-border bg-dark-bg3 p-4">
                    <span className={`${PILL} ${PILL_IDLE}`}>Difference</span>
                    <div className="mt-2 text-2xl font-black tabular-nums text-dark-text">
                      {item.competitor_price !== null && item.tdo_price !== null
                        ? money(Math.abs(item.tdo_price - item.competitor_price))
                        : "—"}
                    </div>
                  </div>
                </div>

                {/* Colour matrix — more columns now that there is room */}
                <div className="w-full rounded-xl border border-dark-border bg-dark-bg2/50 p-4">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <span className={`${PILL} ${PILL_SECTION}`}>Colour Matrix</span>
                    {matrix.length > 0 && (
                      <div className="text-[10px] text-dark-text3 tabular-nums">
                        {missingList.length} missing of {matrix.length}
                      </div>
                    )}
                  </div>
                  {matrix.length === 0 ? (
                    <p className="text-[11px] italic text-dark-text3">
                      This vendor's tab does not carry colour data.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
                      {matrix.map(color => {
                        const isMissing = missing.has(color.toLowerCase());
                        return (
                          <div
                            key={color}
                            className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[11px] font-semibold ${isMissing
                                ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                : "border-dark-border bg-dark-bg3 text-dark-text2"
                              }`}
                          >
                            <span className="truncate">{color}</span>
                            {isMissing ? (
                              <span className="ml-2 shrink-0 text-[9px] font-bold uppercase">Missing</span>
                            ) : (
                              <Check size={13} className="ml-2 shrink-0 text-emerald-400" />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* What the team already recorded on the sheet itself */}
                {(item.sheet_note || item.sheet_done || item.sheet_action_at) && (
                  <div className="w-full rounded-xl border border-dark-border bg-dark-bg2/50 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <span className={`${PILL} ${PILL_SECTION}`}>Sheet Action Log</span>
                      {item.sheet_done && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/20 px-2 py-0.5 text-[9px] font-bold text-emerald-400">
                          <Check size={10} /> {item.sheet_done}
                        </span>
                      )}
                    </div>
                    {item.sheet_note && (
                      <p className="rounded-lg border border-dark-border bg-dark-bg3 p-3 text-[11px] leading-relaxed text-dark-text2">
                        {item.sheet_note}
                      </p>
                    )}
                    {item.sheet_action_at && (
                      <p className="mt-2 text-[10px] text-dark-text3">
                        Recorded on the sheet: {item.sheet_action_at}
                      </p>
                    )}
                    <p className="mt-2 text-[10px] italic text-dark-text3">
                      Read-only — this is the team's own record in the tracker, not something
                      this dashboard writes.
                    </p>
                  </div>
                )}

                {/* Provenance */}
                <div className="w-full rounded-xl border border-dark-border bg-dark-bg2/50 p-4">
                  <div className="mb-3">
                    <span className={`${PILL} ${PILL_SECTION}`}>Source</span>
                  </div>
                  <dl className="grid grid-cols-1 gap-x-8 gap-y-1.5 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
                    {([
                      ["Sheet tab", item.sheet_name || "—"],
                      ["Sheet status", item.raw_status || "—"],
                      ["Competitor", item.competitor_name || "—"],
                      ["First seen", fmtDate(item.first_seen_at)],
                    ] as const).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-3 border-b border-dark-border/40 py-1.5">
                        <dt className={`${PILL} shrink-0 ${PILL_IDLE}`}>{k}</dt>
                        <dd className="truncate text-right font-semibold text-dark-text2" title={String(v)}>{v}</dd>
                      </div>
                    ))}
                  </dl>
                  {item.notes && (
                    <p className="mt-3 rounded-lg border border-dark-border bg-dark-bg3 p-3 text-[11px] text-dark-text2">
                      <span className="font-bold text-dark-text3">Note: </span>{item.notes}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {([
              ["n", "left-4 right-4 top-0 h-2 cursor-ns-resize"],
              ["ne", "right-0 top-0 h-4 w-4 cursor-nesw-resize"],
              ["e", "bottom-4 right-0 top-4 w-2 cursor-ew-resize"],
              ["se", "bottom-0 right-0 h-4 w-4 cursor-nwse-resize rounded-br-xl"],
              ["s", "bottom-0 left-4 right-4 h-2 cursor-ns-resize"],
              ["sw", "bottom-0 left-0 h-4 w-4 cursor-nesw-resize"],
              ["w", "bottom-4 left-0 top-4 w-2 cursor-ew-resize"],
              ["nw", "left-0 top-0 h-4 w-4 cursor-nwse-resize rounded-tl-xl"],
            ] as const).map(([edge, position]) => (
              <div
                key={edge}
                aria-hidden="true"
                onMouseDown={event => startDrag(event, "resize", edge)}
                className={`absolute z-20 ${position} hover:bg-indigo-500/25`}
              />
            ))}
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}
