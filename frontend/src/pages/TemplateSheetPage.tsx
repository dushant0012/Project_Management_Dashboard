import { PanelTitle } from "../components/products/PanelTitle";
import { calendarDateFilters, FilterToolbar, TableControlsWorkspace } from "../components/custom-pages/Filters";
import { matchesTableDateRange, type TableDateRange } from "../lib/tableDateRange";
import type { TableToolbarControls } from "../components/table/TableControlsWorkspace";
import { isValidElement, type ComponentPropsWithoutRef } from "react";
import { FiltersColumnsDropdown, RefreshButton, type ColumnOverrides } from "../components/custom-pages/Filters";
import { ProductTableView } from "../components/table/ProductTableView";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import { ProductTableSortButton } from "../components/custom-pages/Filters";
import { compareTableCellValues } from "../lib/tableSorting";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { Modal } from "../components/panel/Modal";
import { EmojiLibraryPicker } from "../components/custom-pages/EmojiLibraryPicker";
import { DraggableColorPicker } from "../components/custom-pages/DraggableColorPicker";

import { ColumnVisibilityMenu } from "../components/table/ColumnVisibilityMenu";
import { PinnableTable } from "../components/table/PinnableTable";
import ColorableTable from "../components/table/ColorableTable";
import "../components/table/productTableView.css";
import { PageOverlay } from "../components/ui/PageOverlay";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrdersToolbar as ListingToolbar, OrdersPageTitle as ListingPageTitle } from "../components/orders/OrdersToolbar";
import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FileText, RefreshCw, Plus, Minus, ExternalLink, CheckCircle2, AlertTriangle, Pencil, Check, X, Search, Info, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { AddColumnHeader } from "../components/InlineSheetColumnControls";
import { PreviewLightbox } from "../components/ui/PreviewLightbox";
import { PageLoadError } from "../components/ui/PageLoader";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import type { SkeletonColumn } from "../components/ui/PageSkeleton";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";

const DEFAULT_VISIBLE_SHEET_ROWS = 15;
const DEFAULT_PAGINATED_SHEET_PAGE_SIZE = 50;
const ALT_TAG_DATE_COLUMNS = ["last_updated", "last_updated_at", "updated_at", "date_updated", "updated_date", "last_modified", "modified_at", "created_at", "date_created", "created_date", "timestamp", "date"];
const skeletonColumnCache = new Map<string, SkeletonColumn[]>();

function normalizeHeader(header: string) {
  return header.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function isImageUrlColumn(header: string) {
  const normalized = normalizeHeader(header);
  return normalized === "image_url" || normalized === "image" || normalized === "image_link" || normalized === "image_src" || normalized === "variant_image" || normalized.endsWith("_image");
}

function isUrlColumn(header: string) {
  const normalized = normalizeHeader(header);
  return normalized === "url" || normalized.endsWith("_url") || normalized.includes("link");
}

function isProductIdColumn(header: string) {
  const normalized = normalizeHeader(header);
  return normalized === "id" || normalized === "product_id";
}

function isVariantIdColumn(header: string) {
  const normalized = normalizeHeader(header);
  return normalized === "variant_id";
}

function isHttpUrl(value: string) {
  return /^https?:\/\//i.test(value.trim());
}

function formatDisplayUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";

  try {
    return new URL(trimmed).hostname;
  } catch {
    return trimmed.replace(/^https?:\/\//i, "").split("/")[0];
  }
}

function toColumnLetter(index: number) {
  if (index < 0) return "";
  let n = index;
  let result = "";
  while (n >= 0) {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

function TemplateSheetImageCell({
  src,
  onOpen,
  canOpen = true,
}: {
  src: string;
  onOpen: (src: string) => void;
  canOpen?: boolean;
}) {
  if (!isHttpUrl(src)) {
    return <span className="text-[11px] text-dark-text3">-</span>;
  }

  return (
    <div className={`relative ${canOpen ? "group/image" : ""} inline-flex h-11 w-11 items-center justify-center`}>
      <button
        type="button"
        disabled={!canOpen}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (canOpen) onOpen(src);
        }}
        className="h-10 w-10 overflow-hidden rounded-md border border-dark-border bg-dark-bg3 shadow-sm transition-all hover:border-indigo-400/60 hover:ring-2 hover:ring-indigo-500/20"
        title="View image"
      >
        <img
          src={src}
          alt="Template sheet item"
          className="h-full w-full object-cover"
          loading="lazy"
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
        />
      </button>
      <div className="pointer-events-none absolute left-12 top-0 z-[80] hidden group-hover/image:block">
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-1.5 shadow-2xl shadow-black/60">
          <img
            src={src}
            alt="Template sheet preview"
            className="max-h-72 w-auto max-w-[260px] rounded-lg object-contain"
          />
        </div>
      </div>
    </div>
  );
}

interface SheetApi {
  get: (refresh?: boolean, metadata?: boolean, live?: boolean) => Promise<{
    headers: string[];
    columns?: SheetColumn[];
    rows: any[];
    spreadsheet_id: string;
    sheet_name: string;
    source_url?: string;
  }>;
  updateCell: (data: { sheet_row: number; col_index: number; value: any }) => Promise<any>;
  batchUpdate?: (data: { updates: { sheet_row: number; col_index: number; value: any }[] }) => Promise<any>;
  addRow: (data: { values: any[]; sheet_row?: number }) => Promise<any>;
  addColumn: (data: { name: string }) => Promise<any>;
  deleteRow: (sheetRow: number) => Promise<any>;
  deleteColumn: (colIndex: number) => Promise<any>;
  updateColumn: (data: { col_index: number; name: string }) => Promise<any>;
}

interface SheetColumn {
  name: string;
  col_index: number;
  letter?: string;
}

interface SheetEditorCopy {
  title: string;
  description: string;
  connectionSheetTitle: string;
  connectionSubtitle: string;
  connectionLinkLabel: string;
  connectionDescription: string;
  usedIn: string[];
  configEnvName: string;
  lightboxFilename: string;
}

interface Props {
  auth: {
    user: { id?: number; name: string; role: string } | null;
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
    sections?: SectionAccess | null;
  };
  sheetApi?: SheetApi;
  editSection?: string;
  copy?: Partial<SheetEditorCopy>;
  embedded?: boolean;
  headerActionsPortalId?: string;
  sheetKey?: string;
  title?: string;
  description?: string;
  connectionLabel?: string;
  usedIn?: string[];
  configEnvLabel?: string;
  showInternalTabs?: boolean;
  overviewTabLabel?: string;
  showInlineBlankRows?: boolean;
  showHeader?: boolean;
  showColumnLetters?: boolean;
  paginated?: boolean;
  pageSize?: number;
  compact?: boolean;
  renderConnectionExtra?: () => React.ReactNode;
  createdDate?: string;
  tabNameString?: string;
  allowBulkEdit?: boolean;
  canEditSheet?: boolean;
  storageLabel?: string;
  canViewImage?: boolean;
  canRefresh?: boolean;
  canManageColumns?: boolean;
  hiddenColumnNames?: string[];
}

const DEFAULT_COPY: SheetEditorCopy = {
  title: "Template Sheet",
  description: "Merchandising configuration tracker - live bidirectional sync with Google Sheets",
  connectionSheetTitle: "Template Sheet Connection Sheet",
  connectionSubtitle: "Template Sheet Connection",
  connectionLinkLabel: "Template Sheet Link:",
  connectionDescription:
    "Pulls live spreadsheet data from the connected Google Sheet. Click below to configure connections.",
  usedIn: ["Merchandising", "Core Tracker"],
  configEnvName: "GOOGLE_SHEETS_LINK",
  lightboxFilename: "google_sheets_connection_guide",
};

function SheetOverviewTable({ enhanced, id, children, order, onOrderChange, pinScope, columns }: { enhanced: boolean; id: string; children: ReactNode; order: string[]; onOrderChange: (keys: string[]) => void; pinScope: string; columns: { key: string; label: string }[] }) {
  return enhanced ? <ProductTableView id={id} label="Alt Tag" fitToContainer manageColumns={false} order={order} onOrderChange={onOrderChange}>{children}</ProductTableView> : <ColorableTable id={id}>{isValidElement<ComponentPropsWithoutRef<"table">>(children) && children.type === "table" ? <PinnableTable {...children.props} pinScope={pinScope} columns={columns} leadingKeys={["__row"]} /> : children}</ColorableTable>;
}

export default function TemplateSheetPage({
  auth,
  sheetApi: providedSheetApi,
  editSection = "merchandising",
  copy: copyOverrides,
  embedded = false,
  headerActionsPortalId,
  sheetKey = "template",
  title,
  description,
  connectionLabel,
  usedIn,
  configEnvLabel,
  showInternalTabs = true,
  overviewTabLabel = "Sheet Data",
  showInlineBlankRows = true,
  showHeader = true,
  paginated = false,
  pageSize = DEFAULT_PAGINATED_SHEET_PAGE_SIZE,
  compact = false,
  showColumnLetters = true,
  renderConnectionExtra,
  createdDate,
  tabNameString,
  allowBulkEdit = false,
  canEditSheet = true,
  storageLabel = "Google Sheet",
  canViewImage: providedCanViewImage = true,
  canRefresh: providedCanRefresh = true,
  canManageColumns: providedCanManageColumns = true,
  hiddenColumnNames = [],
}: Props) {
  const { dashboards } = useDashboardMenu();
  const isAltTag = sheetKey === "alt_tag";
  const dashboard = dashboards.find(item => item.id === "alt_tag");
  const canFeature = useCallback((name: string) => {
    // Custom sheets and the template bypass catalog permissions, but not the
    // code-level switch that parks every Connection Sheet view.
    if (!isDashboardTabOn(dashboards, sheetKey, name)) return false;
    if (!isAltTag) return true;
    if (!canUseDashboardFeature(dashboard, `can_feature_alt_tag_${name}`, auth.user?.role, auth.sections?.collection, dashboards)) return false;
    const visited = new Set<string>();
    let key: string | null | undefined = `can_feature_alt_tag_${name}`;
    while (key) {
      if (visited.has(key) || !isDashboardTabOn(dashboards, "alt_tag", key.replace(/^can_feature_alt_tag_/, ""))) return false;
      visited.add(key);
      const feature = dashboard?.features?.find(item => item.key === key);
      if (!feature) return false;
      key = feature.parent_key;
    }
    return true;
  }, [sheetKey, isAltTag, dashboard, dashboards, auth.user?.role, auth.sections?.collection]);
  const canEdit = auth.canEdit(editSection) && canEditSheet;
  const canEditCells = canEdit && canFeature("edit_cells");
  const canAddRows = canEdit && canFeature("add_rows");
  const canDeleteRows = canEdit && canFeature("delete_rows");
  const canAddColumns = canEdit && canFeature("add_columns");
  const canEditColumns = canEdit && canFeature("edit_columns");
  const canDeleteColumns = canEdit && canFeature("delete_columns");
  const canViewImage = providedCanViewImage && canFeature("image");
  const canRefresh = providedCanRefresh && canFeature("refresh");
  const canManageColumns = providedCanManageColumns && canFeature("columns");
  const canLiveSync = canFeature("live_sync");
  const canOverview = canFeature("overview");
  const canRead = canOverview || canFeature("connection_sheet") || canFeature("connection");
  const permissionRef = useRef({ edit: canEditCells, addRows: canAddRows, deleteRows: canDeleteRows, addColumns: canAddColumns, editColumns: canEditColumns, deleteColumns: canDeleteColumns, bulk: canEditSheet, image: canViewImage, refresh: canRefresh, columns: canManageColumns, live: canLiveSync });
  permissionRef.current = { edit: canEditCells, addRows: canAddRows, deleteRows: canDeleteRows, addColumns: canAddColumns, editColumns: canEditColumns, deleteColumns: canDeleteColumns, bulk: canEditSheet, image: canViewImage, refresh: canRefresh, columns: canManageColumns, live: canLiveSync };

  const tabsList = useMemo(() => {
    return (tabNameString || "").split(",").map(t => t.trim()).filter(Boolean);
  }, [tabNameString]);

  const [selectedGoogleTab, setSelectedGoogleTab] = useState<string>("");

  useEffect(() => {
    if (tabsList.length > 0 && !tabsList.includes(selectedGoogleTab)) {
      setSelectedGoogleTab(tabsList[0]);
    }
  }, [tabsList, selectedGoogleTab]);

  const renderGoogleSubTabs = () => {
    if (tabsList.length <= 1) return null;
    return (
      <div className="flex gap-1.5 p-1 bg-dark-bg/60 rounded-lg border border-dark-border/40 select-none">
        {tabsList.map((t) => {
          const isSel = selectedGoogleTab === t;
          const isLoadingThisTab = isSel && isUserFetching;
          return (
            <button aria-busy={Boolean(isLoadingThisTab)}
              key={t}
              type="button"
              disabled={(isUserFetching) || Boolean(isLoadingThisTab)}
              onClick={() => setSelectedGoogleTab(t)}
              className={`px-3 py-1 rounded-md text-[10px] font-bold transition-all flex items-center gap-1.5 ${isSel
                ? "bg-indigo-600 text-white shadow-sm font-sans"
                : "text-dark-text3 hover:text-dark-text2 hover:bg-dark-bg3/30 font-sans"
                } ${isUserFetching ? "cursor-wait" : ""}`}
            >
              {isLoadingThisTab && <RefreshCw size={10} className=" text-white" />}
              {t}
              <span className="sr-only">{(isLoadingThisTab) ? "Loading…" : ""}</span></button>
          );
        })}
      </div>
    );
  };

  const sheetApi = useMemo<SheetApi>(() => {
    if (providedSheetApi) return providedSheetApi;
    const named = api.templateSheet.forSheet(sheetKey, selectedGoogleTab || undefined);
    return { ...named, get: (refresh = false, metadata = false, live = false) => named.get({ refresh, metadata, live }) };
  }, [providedSheetApi, sheetKey, selectedGoogleTab]);
  const readScope = useMemo(() => ({ canRead, metadata: isAltTag && !canOverview }), [canRead, canOverview, isAltTag, sheetApi, auth.user?.id]);
  const mountedRef = useRef(false);
  const readVersionRef = useRef(0);
  const actionScopesRef = useRef<Record<string, { allowed: boolean; source: typeof readScope }>>({});
  const actionScopes: typeof actionScopesRef.current = {};
  for (const [name, allowed] of Object.entries(permissionRef.current)) {
    const previous = actionScopesRef.current[name];
    actionScopes[name] = previous?.allowed === allowed && previous.source === readScope ? previous : { allowed, source: readScope };
  }
  actionScopesRef.current = actionScopes;
  const liveReadRef = useRef(readScope);
  liveReadRef.current = readScope;
  const beginAction = (name: keyof typeof permissionRef.current) => {
    const scope = actionScopes[name];
    const source = viewScope;
    return () => mountedRef.current && permissionRef.current[name] && actionScopesRef.current[name] === scope
      && (name === "refresh" || name === "live" || (liveViewRef.current === source && (!isAltTag || activeTabRef.current === "overview")));
  };
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; readVersionRef.current += 1; }; }, []);

  const copy = {
    ...DEFAULT_COPY,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(connectionLabel ? { connectionSubtitle: connectionLabel } : {}),
    ...(usedIn ? { usedIn } : {}),
    ...(configEnvLabel ? { configEnvName: configEnvLabel } : {}),
    ...copyOverrides,
  };

  const [requestedTab, setActiveTab] = useState<"overview" | "connection_sheet" | "connection">("overview");
  const availableTabs = (["overview", "connection_sheet", "connection"] as const).filter(canFeature);
  const availableTabsRef = useRef(availableTabs);
  availableTabsRef.current = availableTabs;
  const activeTab = availableTabs.includes(requestedTab) ? requestedTab : availableTabs[0];
  const inPanel = useWorkspaceSubtabs(showInternalTabs && !embedded ? availableTabs.map(key => ({ key, label: key === "overview" ? overviewTabLabel : key === "connection_sheet" ? "Connection Sheet" : "Connection" })) : [], activeTab, key => setActiveTab(key as never));
  const viewScope = useMemo(() => ({}), [readScope, activeTab]);
  const liveViewRef = useRef(viewScope);
  liveViewRef.current = viewScope;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  useEffect(() => { if (activeTab && activeTab !== requestedTab) setActiveTab(activeTab); }, [activeTab, requestedTab]);
  const sheetLike = embedded;
  const [loading, setLoading] = useState(true);
  const [storedData, setData] = useState<{
    headers: string[];
    columns?: SheetColumn[];
    rows: any[];
    spreadsheet_id: string;
    sheet_name: string;
  } | null>(null);
  const [dataScope, setDataScope] = useState(readScope);
  const data = dataScope === readScope ? storedData : null;

  const dataRef = useRef<any>(null);
  dataRef.current = data;

  // Syncing states
  const [isFetching, setIsFetching] = useState(false);
  // isUserFetching = true only for user-initiated fetches (Refresh button / tab switch).
  // Background auto-sync polls use isFetching but NOT isUserFetching, so the UI stays silent.
  const [isUserFetching, setIsUserFetching] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [headerActionsTarget, setHeaderActionsTarget] = useState<HTMLElement | null>(null);
  const [tableToolbarTarget, setTableToolbarTarget] = useState<HTMLDivElement | null>(null);

  // Search & Filtering
  const [searchQuery, setSearchQuery] = useState("");
  const [imageSrcFilter, setImageSrcFilter] = useState<"all" | "filled">("all");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("search") || params.get("style");
    if (q) {
      setSearchQuery(q);
    }
  }, [window.location.search]);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);


  // Spreadsheet cell syncing
  const [savingCellKey, setSavingCellKey] = useState<string | null>(null);
  const [activeCellKey, setActiveCellKey] = useState<string | null>(null);
  const [editingVisualCellKey, setEditingVisualCellKey] = useState<string | null>(null);

  // Adding Row
  const [showAddModal, setShowAddModal] = useState(false);
  const [newRowValues, setNewRowValues] = useState<Record<string, string>>({});
  const [newRowCount, setNewRowCount] = useState(1);
  const [addingRow, setAddingRow] = useState(false);
  const [blankRowDrafts, setBlankRowDrafts] = useState<Record<number, Record<string, string>>>({});
  const [savingBlankRowIndex, setSavingBlankRowIndex] = useState<number | null>(null);
  const [extraBlankRows, setExtraBlankRows] = useState(0);
  const [removedBlankRows, setRemovedBlankRows] = useState(0);
  const [pendingBlankRowFocus, setPendingBlankRowFocus] = useState<number | null>(null);

  // Editing Column Header
  const [isEditingHeader, setIsEditingHeader] = useState<number | null>(null);
  const [editHeaderValue, setEditHeaderValue] = useState("");
  const [savingHeader, setSavingHeader] = useState(false);

  // Deleting Column
  const [deletingColIdx, setDeletingColIdx] = useState<number | null>(null);
  const [deletingColName, setDeletingColName] = useState("");
  const deleteDialogScope = useMemo(() => ({ target: deletingColIdx }), [deletingColIdx, viewScope]);
  const deleteDialogRef = useRef(deleteDialogScope);
  deleteDialogRef.current = deleteDialogScope;
  const headerDialogScope = useMemo(() => ({ target: isEditingHeader }), [isEditingHeader, viewScope]);
  const headerDialogRef = useRef(headerDialogScope);
  headerDialogRef.current = headerDialogScope;

  // Bulk Edit state
  const [selectedRowIndices, setSelectedRowIndices] = useState<number[]>([]);
  const [isBulkEditModalOpen, setIsBulkEditModalOpen] = useState(false);
  const [bulkEditValues, setBulkEditValues] = useState<Record<number, Record<number, string>>>({});
  const [savingBulkEdit, setSavingBulkEdit] = useState(false);

  // Column visibility states
  const [hiddenColumns, setHiddenColumns] = useState<string[]>([]);
  const [hiddenBulkColumns, setHiddenBulkColumns] = useState<string[]>([]);
  const altColumnScope = `${sheetKey}:${selectedGoogleTab}`;
  const [altColumnOrders, setAltColumnOrders] = useUserPreferenceState<Record<string, string[]>>("altTag.columnOrders", {});
  const [altColumnOverrides, setAltColumnOverrides] = useUserPreferenceState<Record<string, ColumnOverrides>>("altTag.columnOverrides", {});
  const altAppearance = altColumnOverrides[altColumnScope] || {};
  const [altAddColumnOpen, setAltAddColumnOpen] = useState(false);
  const [altNewColumnName, setAltNewColumnName] = useState("");
  const [altNewColumnEmoji, setAltNewColumnEmoji] = useState("");
  const [altNewColumnColor, setAltNewColumnColor] = useState("");
  const [altColumnPicker, setAltColumnPicker] = useState<"emoji" | "color" | null>(null);
  const [altColumnSaving, setAltColumnSaving] = useState(false);
  const [altColumnError, setAltColumnError] = useState("");
  useEffect(() => { setAltAddColumnOpen(false); setAltColumnError(""); }, [altColumnScope, canAddColumns]);


  useEffect(() => {
    if (!canEditCells) {
      setEditingVisualCellKey(null);
      setActiveCellKey(null);
      setSavingCellKey(null);
    }
    if (!canAddRows) { setShowAddModal(false); setBlankRowDrafts({}); setSavingBlankRowIndex(null); setAddingRow(false); }
    if (!canDeleteColumns) { setDeletingColIdx(null); setDeletingCol(false); }
    if (!canEditColumns) { setIsEditingHeader(null); setSavingHeader(false); }
    if (!canDeleteRows) setDeletingRowIndex(null);
    if (!canEditSheet) setIsBulkEditModalOpen(false);
    if (!canViewImage) setLightboxImage(null);
    if (!canLiveSync) setIsLive(false);
  }, [canEditCells, canAddRows, canDeleteRows, canEditColumns, canDeleteColumns, canEditSheet, canViewImage, canLiveSync]);
  useEffect(() => {
    setShowAddModal(false); setDeletingColIdx(null); setIsEditingHeader(null);
    setEditingVisualCellKey(null); setActiveCellKey(null); setLightboxImage(null);
    setIsBulkEditModalOpen(false);
    setBlankRowDrafts({}); setBulkEditValues({}); setNewRowValues({});
    setSavingCellKey(null); setSavingBlankRowIndex(null); setAddingRow(false); setSavingHeader(false); setDeletingCol(false); setDeletingRowIndex(null);
  }, [viewScope]);

  const toggleColumn = (colName: string) => {
    if (!beginAction("columns")()) return;
    setHiddenColumns((prev) =>
      prev.includes(colName) ? prev.filter((c) => c !== colName) : [...prev, colName]
    );
  };

  const resetColumns = () => { if (beginAction("columns")()) setHiddenColumns([]); };

  const toggleBulkColumn = (colName: string) => {
    if (!beginAction("columns")()) return;
    setHiddenBulkColumns((prev) =>
      prev.includes(colName) ? prev.filter((c) => c !== colName) : [...prev, colName]
    );
  };

  const resetBulkColumns = () => { if (beginAction("columns")()) setHiddenBulkColumns([]); };

  // Clear selected rows when switching sheets or tabs
  useEffect(() => {
    setSelectedRowIndices([]);
  }, [sheetKey, selectedGoogleTab]);

  const handleOpenBulkEdit = () => {
    if (!permissionRef.current.bulk || !data) return;
    const initialValues: Record<number, Record<number, string>> = {};
    selectedRowIndices.forEach((rowNum) => {
      const row = data.rows.find((r) => r.sheet_row === rowNum);
      if (row) {
        const rowVals: Record<number, string> = {};
        sheetColumns.forEach((col) => {
          rowVals[col.col_index] = getRowCellValue(row, col);
        });
        initialValues[rowNum] = rowVals;
      }
    });
    setBulkEditValues(initialValues);
    setIsBulkEditModalOpen(true);
  };

  const handleBulkEditValueChange = (rowNum: number, colIndex: number, val: string) => {
    if (!permissionRef.current.bulk) return;
    setBulkEditValues((prev) => ({
      ...prev,
      [rowNum]: {
        ...prev[rowNum],
        [colIndex]: val,
      },
    }));
  };

  const handleSaveBulkEdit = async () => {
    if (!permissionRef.current.bulk || !data) return;
    setSavingBulkEdit(true);
    setErrorMsg("");
    try {
      const updatesList: { sheet_row: number; col_index: number; value: any }[] = [];

      selectedRowIndices.forEach((rowNum) => {
        const originalRow = data.rows.find((r) => r.sheet_row === rowNum);
        if (originalRow) {
          sheetColumns.forEach((col) => {
            const originalVal = getRowCellValue(originalRow, col);
            const newVal = bulkEditValues[rowNum]?.[col.col_index] ?? "";
            if (newVal !== originalVal) {
              updatesList.push({
                sheet_row: rowNum,
                col_index: col.col_index,
                value: newVal,
              });
            }
          });
        }
      });

      if (updatesList.length > 0 && sheetApi.batchUpdate) {
        await sheetApi.batchUpdate({ updates: updatesList });

        // Update local state directly to reflect updates immediately
        const updatedRows = data.rows.map((row) => {
          const rowUpdates = updatesList.filter((u) => u.sheet_row === row.sheet_row);
          if (rowUpdates.length > 0) {
            const newRow = { ...row };
            rowUpdates.forEach((u) => {
              const col = sheetColumns.find((c) => c.col_index === u.col_index);
              if (col) {
                newRow[col.name] = u.value;
                newRow[`__col_${u.col_index}`] = u.value;
              }
            });
            return newRow;
          }
          return row;
        });
        setData({ ...data, rows: updatedRows });
      }

      setSuccessMsg("Rows updated successfully");
      setTimeout(() => setSuccessMsg(""), 2000);
      setIsBulkEditModalOpen(false);
      setSelectedRowIndices([]);
      fetchData(true);
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to save bulk edits");
    } finally {
      setSavingBulkEdit(false);
    }
  };

  const isDateCol = (name: string) => {
    const lower = name.toLowerCase();
    return lower.includes("date") || lower.includes("time");
  };

  const parseDateToInputFormat = (val: string) => {
    if (!val) return "";
    const d = new Date(val);
    if (isNaN(d.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    const year = d.getFullYear();
    const month = pad(d.getMonth() + 1);
    const day = pad(d.getDate());
    const hours = pad(d.getHours());
    const minutes = pad(d.getMinutes());
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  };

  const formatInputToSheetDate = (inputVal: string) => {
    if (!inputVal) return "";
    const d = new Date(inputVal);
    if (isNaN(d.getTime())) return inputVal;
    const pad = (n: number) => String(n).padStart(2, "0");
    const month = pad(d.getMonth() + 1);
    const day = pad(d.getDate());
    const year = d.getFullYear();
    const hours = pad(d.getHours());
    const minutes = pad(d.getMinutes());
    const seconds = pad(d.getSeconds());
    return `${month}/${day}/${year} ${hours}:${minutes}:${seconds}`;
  };

  const [deletingCol, setDeletingCol] = useState(false);
  const [deletingRowIndex, setDeletingRowIndex] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  useEffect(() => { setDeletingCol(false); }, [deleteDialogScope]);
  useEffect(() => { setSavingHeader(false); }, [headerDialogScope]);

  const headerInputRef = useRef<HTMLInputElement>(null);
  const blankInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const sheetColumns = useMemo(
    () =>
      data?.columns?.length
        ? data.columns
        : (data?.headers || []).map((name, index) => ({ name, col_index: index })),
    [data?.columns, data?.headers]
  );
  const hiddenColumnNameSet = useMemo(
    () => new Set(hiddenColumnNames.map(name => normalizeHeader(name))),
    [hiddenColumnNames],
  );
  const visibleHeaders = useMemo(() => sheetColumns.map((col) => col.name), [sheetColumns]);
  const renderedColumns = useMemo(() => {
    const columns = sheetColumns.filter((c) => !hiddenColumns.includes(c.name) && !hiddenColumnNameSet.has(normalizeHeader(c.name)));
    if (!isAltTag) return columns;
    const order = [...new Set([...(altColumnOrders[altColumnScope] || []), ...sheetColumns.map(column => column.name)])];
    return columns.sort((left, right) => order.indexOf(left.name) - order.indexOf(right.name));
  }, [sheetColumns, hiddenColumns, hiddenColumnNameSet, isAltTag, altColumnOrders, altColumnScope]);
  const liveSkeletonColumns = useMemo<SkeletonColumn[]>(() => renderedColumns.map(column => ({
    key: String(column.col_index), label: column.name, kind: isUrlColumn(column.name) ? "link" : "text",
  })), [renderedColumns]);
  const skeletonCacheKey = JSON.stringify([auth.user?.id, sheetKey, selectedGoogleTab, readScope.metadata, hiddenColumns]);
  const skeletonColumns = data ? liveSkeletonColumns : providedSheetApi ? [] : skeletonColumnCache.get(skeletonCacheKey) || [];
  useEffect(() => {
    if (!data || !canRead || providedSheetApi) return;
    skeletonColumnCache.set(skeletonCacheKey, liveSkeletonColumns);
    if (skeletonColumnCache.size > 50) {
      const oldestKey = skeletonColumnCache.keys().next().value;
      if (oldestKey !== undefined) skeletonColumnCache.delete(oldestKey);
    }
  }, [data, canRead, providedSheetApi, skeletonCacheKey, liveSkeletonColumns]);

  const renderedBulkColumns = useMemo(() => {
    return sheetColumns.filter((c) => !hiddenBulkColumns.includes(c.name));
  }, [sheetColumns, hiddenBulkColumns]);
  const columnKey = (col: SheetColumn) => `__col_${col.col_index}`;
  const columnLabel = (col: SheetColumn) => col.letter || toColumnLetter(col.col_index);
  const getRowCellValue = (row: any, col: SheetColumn) => String(row[columnKey(col)] ?? row[col.name] ?? "");

  // Fetch data
  // isSilent=true → background auto-poll (no UI spinner shown)
  // isSilent=false → user-initiated (Refresh button / initial load / tab switch → show spinner)
  const fetchData = useCallback(async (isSilent = false, explicitRefresh = false, livePoll = false) => {
    const scope = readScope;
    const refreshScope = actionScopesRef.current.refresh;
    const liveScope = actionScopesRef.current.live;
    if (!mountedRef.current || liveReadRef.current !== scope || !scope.canRead || (explicitRefresh && !permissionRef.current.refresh) || (livePoll && !permissionRef.current.live)) return;
    const version = ++readVersionRef.current;
    const canContinue = () => mountedRef.current && liveReadRef.current === scope && readVersionRef.current === version
      && (!explicitRefresh || (actionScopesRef.current.refresh === refreshScope && permissionRef.current.refresh))
      && (!livePoll || (actionScopesRef.current.live === liveScope && permissionRef.current.live));
    if (!isSilent && !dataRef.current) setLoading(true);
    setIsFetching(true);
    if (explicitRefresh) setIsUserFetching(true);
    setErrorMsg("");
    try {
      const res = await sheetApi.get(explicitRefresh, scope.metadata, livePoll);
      if (!canContinue()) return;
      setDataScope(scope);
      setData(res);
      setLastLoadedAt(new Date());
      // Initialize add row form values
      if (res.columns?.length || res.headers) {
        const initialForm: Record<string, string> = {};
        const columns = res.columns?.length
          ? res.columns
          : (res.headers || []).map((name, index) => ({ name, col_index: index }));
        columns.forEach((col) => {
          initialForm[`__col_${col.col_index}`] = "";
        });
        setNewRowValues(initialForm);
      }
    } catch (err: any) {
      if (canContinue()) setErrorMsg(err.message || "Failed to load sheet data");
    } finally {
      if (canContinue()) { setLoading(false); setIsFetching(false); setIsUserFetching(false); }
    }
  }, [sheetApi, readScope]);

  // Poll for changes (Auto-Sync)
  useEffect(() => {
    setData(null); setLoading(false); setIsFetching(false); setIsUserFetching(false); setErrorMsg(""); setSuccessMsg(""); setLastLoadedAt(null);
    fetchData();
  }, [fetchData]);
  useEffect(() => {
    if (!canRefresh && isUserFetching) { setIsFetching(false); setIsUserFetching(false); void fetchData(true); }
  }, [canRefresh, fetchData]);

  useEffect(() => {
    if (!isLive || !canLiveSync || !readScope.canRead) return;
    const canPoll = beginAction("live");
    const interval = setInterval(() => {
      if (!canPoll() || activeCellKey || savingCellKey || savingBlankRowIndex !== null) return;
      fetchData(true, false, true);
    }, 15000); // Poll every 15 seconds
    return () => clearInterval(interval);
  }, [isLive, canLiveSync, readScope, fetchData, activeCellKey, savingCellKey, savingBlankRowIndex]);

  const handleCellValueChange = (sheetRow: number, col: SheetColumn, value: string) => {
    if (!beginAction("edit")()) return;
    setData((prev) => {
      if (!prev) return prev;

      return {
        ...prev,
        rows: prev.rows.map((row) =>
          row.sheet_row === sheetRow ? { ...row, [col.name]: value, [columnKey(col)]: value } : row
        ),
      };
    });
  };

  // Handle cell autosave
  const handleSaveCell = async (
    sheetRow: number,
    colIndex: number,
    headerName: string,
    value: string
  ) => {
    const canContinue = beginAction("edit");
    if (!canContinue()) return;

    const cellKey = `${sheetRow}:${colIndex}`;
    if (savingCellKey === cellKey) return;

    setSavingCellKey(cellKey);
    setErrorMsg("");
    try {
      await sheetApi.updateCell({
        sheet_row: sheetRow,
        col_index: colIndex,
        value,
      });
      if (!canContinue()) return;

      if (data) {
        const updatedRows = data.rows.map((row) => {
          if (row.sheet_row === sheetRow) {
            return { ...row, [headerName]: value, [`__col_${colIndex}`]: value };
          }
          return row;
        });
        setData({ ...data, rows: updatedRows });
      }

      setSuccessMsg("Cell synced successfully");
      setTimeout(() => { if (canContinue()) setSuccessMsg(""); }, 2000);
      fetchData(true);
    } catch (err: any) {
      if (canContinue()) setErrorMsg(err.message || "Failed to save cell");
    } finally {
      if (canContinue()) setSavingCellKey(null);
    }
  };

  // Handle add row
  const handleAddRowSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const canContinue = beginAction("addRows");
    if (!canContinue() || !data) return;

    setAddingRow(true);
    setErrorMsg("");
    try {
      const values = sheetColumns.map((col) => newRowValues[columnKey(col)] || "");
      await Promise.all(Array.from({ length: newRowCount }, () => sheetApi.addRow({ values })));
      if (!canContinue()) return;
      setSuccessMsg("Row appended successfully");
      setTimeout(() => { if (canContinue()) setSuccessMsg(""); }, 3000);
      setShowAddModal(false);
      setNewRowValues({});
      setNewRowCount(1);
      fetchData(true); // Refetch full list after confirmed Google Sheets write
    } catch (err: any) {
      if (canContinue()) setErrorMsg(err.message || "Failed to append row");
    } finally {
      if (canContinue()) setAddingRow(false);
    }
  };

  const handleBlankRowChange = (draftIndex: number, col: SheetColumn, value: string) => {
    if (!beginAction("addRows")()) return;
    setBlankRowDrafts((prev) => ({
      ...prev,
      [draftIndex]: {
        ...(prev[draftIndex] || {}),
        [columnKey(col)]: value,
      },
    }));
  };

  const handleBlankRowCommit = async (draftIndex: number) => {
    const canContinue = beginAction("addRows");
    if (!canContinue() || !data || savingBlankRowIndex !== null) return;

    const draft = blankRowDrafts[draftIndex] || {};
    const hasValue = sheetColumns.some((col) => String(draft[columnKey(col)] || "").trim() !== "");
    if (!hasValue) return;

    setSavingBlankRowIndex(draftIndex);
    setErrorMsg("");
    try {
      const sheetRow = firstBlankSheetRow + draftIndex;
      const updates = sheetColumns
        .map((col) => ({
          colIndex: col.col_index,
          headerName: col.name,
          value: draft[columnKey(col)] || "",
        }))
        .filter(({ value }) => String(value).trim() !== "");

      if (isAltTag) {
        const values: string[] = Array(Math.max(0, ...sheetColumns.map(col => col.col_index)) + 1).fill("");
        updates.forEach(({ colIndex, value }) => { values[colIndex] = value; });
        await sheetApi.addRow({ sheet_row: sheetRow, values });
      } else await Promise.all(
        updates.map(({ colIndex, value }) =>
          sheetApi.updateCell({
            sheet_row: sheetRow,
            col_index: colIndex,
            value,
          })
        )
      );
      if (!canContinue()) return;
      setBlankRowDrafts((prev) => {
        const next = { ...prev };
        delete next[draftIndex];
        return next;
      });
      if (draftIndex >= minimumBlankRowCount) {
        setExtraBlankRows((count) => Math.max(0, count - 1));
      }
      setSuccessMsg("Row synced successfully");
      setTimeout(() => { if (canContinue()) setSuccessMsg(""); }, 2500);
      fetchData(true);
    } catch (err: any) {
      if (canContinue()) setErrorMsg(err.message || "Failed to sync row");
    } finally {
      if (canContinue()) setSavingBlankRowIndex(null);
    }
  };

  const addColumnByName = async (name: string) => {
    const canContinue = beginAction("addColumns");
    if (!canContinue() || !data) return;

    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMsg("Column name cannot be empty");
      throw new Error("Column name cannot be empty");
    }

    // Verify it doesn't already exist
    if (visibleHeaders.some((h) => h.toLowerCase() === trimmed.toLowerCase())) {
      setErrorMsg("A column with that name already exists");
      throw new Error("A column with that name already exists");
    }

    setErrorMsg("");
    await sheetApi.addColumn({ name: trimmed });
    if (!canContinue()) return;
    setSuccessMsg(`Column "${trimmed}" added successfully`);
    setTimeout(() => { if (canContinue()) setSuccessMsg(""); }, 3000);
    fetchData(); // Refetch to show new column header
  };

  // Handle edit column header
  const handleSaveHeader = async (colIndex: number) => {
    const allowed = beginAction("editColumns");
    const canContinue = () => allowed() && headerDialogRef.current === headerDialogScope && headerDialogScope.target === colIndex;
    if (!canContinue()) return;
    if (savingHeader) return;

    const trimmed = editHeaderValue.trim();

    setSavingHeader(true);
    setErrorMsg("");
    try {
      await sheetApi.updateColumn({
        col_index: colIndex,
        name: trimmed,
      });
      if (!canContinue()) return;

      setSuccessMsg("Column header updated successfully");
      setTimeout(() => { if (allowed()) setSuccessMsg(""); }, 3000);
      setIsEditingHeader(null);
      fetchData();
    } catch (err: any) {
      if (canContinue()) setErrorMsg(err.message || "Failed to update column header");
    } finally {
      if (canContinue()) setSavingHeader(false);
    }
  };

  // Handle delete column
  const handleDeleteColConfirm = async () => {
    const allowed = beginAction("deleteColumns");
    const canContinue = () => allowed() && deleteDialogRef.current === deleteDialogScope && deleteDialogScope.target !== null;
    if (!canContinue() || deletingColIdx === null) return;

    setDeletingCol(true);
    setErrorMsg("");
    try {
      await sheetApi.deleteColumn(deletingColIdx);
      if (!canContinue()) return;
      setSuccessMsg(`Column "${deletingColName}" deleted successfully`);
      setTimeout(() => { if (allowed()) setSuccessMsg(""); }, 3000);
      setDeletingColIdx(null);
      fetchData();
    } catch (err: any) {
      if (canContinue()) setErrorMsg(err.message || "Failed to delete column");
    } finally {
      if (canContinue()) setDeletingCol(false);
    }
  };

  const handleRemoveRow = async (sheetRow: number) => {
    const canContinue = beginAction("deleteRows");
    if (!canContinue() || deletingRowIndex !== null) return;

    setDeletingRowIndex(sheetRow);
    setErrorMsg("");
    try {
      await sheetApi.deleteRow(sheetRow);
      if (!canContinue()) return;
      setData((prev) =>
        prev
          ? {
            ...prev,
            rows: prev.rows.filter((row) => row.sheet_row !== sheetRow),
          }
          : prev
      );
      setSuccessMsg(`Row #${sheetRow} removed successfully`);
      setTimeout(() => { if (canContinue()) setSuccessMsg(""); }, 2500);
      fetchData(true);
    } catch (err: any) {
      if (canContinue()) setErrorMsg(err.message || "Failed to remove row");
    } finally {
      if (canContinue()) setDeletingRowIndex(null);
    }
  };

  const handleRemoveBlankRow = (draftIndex: number) => {
    if (!beginAction("addRows")()) return;

    setBlankRowDrafts((prev) => {
      const next: Record<number, Record<string, string>> = {};
      Object.entries(prev).forEach(([key, value]) => {
        const index = Number(key);
        if (index < draftIndex) {
          next[index] = value;
        } else if (index > draftIndex) {
          next[index - 1] = value;
        }
      });
      return next;
    });

    if (draftIndex >= minimumBlankRowCount) {
      setExtraBlankRows((count) => Math.max(0, count - 1));
    } else {
      setRemovedBlankRows((count) => count + 1);
    }
  };

  // Focus input when header editing starts
  useEffect(() => {
    if (isEditingHeader !== null && headerInputRef.current) {
      headerInputRef.current.focus();
      headerInputRef.current.select();
    }
  }, [isEditingHeader]);

  useEffect(() => {
    if (pendingBlankRowFocus === null || !sheetColumns.length) return;

    const firstCol = sheetColumns[0];
    const input = blankInputRefs.current[`${pendingBlankRowFocus}:${columnKey(firstCol)}`];
    if (!input) return;

    input.focus();
    input.select();
    setPendingBlankRowFocus(null);
  }, [pendingBlankRowFocus, sheetColumns]);

  useEffect(() => {
    setRemovedBlankRows(0);
  }, [data?.rows.length, data?.headers.length]);

  // Filtered rows
  const imageSrcColumn = useMemo(
    () => sheetColumns.find((col) => normalizeHeader(col.name) === "image_src"),
    [sheetColumns]
  );
  const [sheetSort, setSheetSort] = useState<{ column: number; direction: "asc" | "desc" } | null>(null);
  const [altDateRange, setAltDateRange] = useState<TableDateRange>({ start: "", end: "" });
  const altDateColumn = useMemo(() => {
    if (!isAltTag) return undefined;
    const columns = sheetColumns.map(column => ({ column, name: normalizeHeader(column.name.replace(/\s*\([^)]*\)\s*$/, "")) }));
    const preferred = ALT_TAG_DATE_COLUMNS.map(name => columns.find(column => column.name === name)).find(Boolean);
    return preferred?.column ?? columns.find(column => /(?:^|_)(?:(?:date|timestamp)(?:_|$)|(?:created|updated|modified|added)_at$)/.test(column.name))?.column;
  }, [isAltTag, sheetColumns]);
  const hasAltDateRange = Boolean(altDateColumn && (altDateRange.start || altDateRange.end));
  const filteredRows = (data
    ? data.rows.filter((row) => {
      if (altDateColumn && !matchesTableDateRange(getRowCellValue(row, altDateColumn), altDateRange)) return false;
      if (imageSrcFilter === "filled" && imageSrcColumn && !getRowCellValue(row, imageSrcColumn).trim()) {
        return false;
      }
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      return sheetColumns.some((col) => getRowCellValue(row, col).toLowerCase().includes(q));
    })
    : []).sort((left, right) => {
      if (!isAltTag || !sheetSort) return 0;
      const column = sheetColumns.find(column => column.col_index === sheetSort.column);
      if (!column) return 0;
      return compareTableCellValues(getRowCellValue(left, column), getRowCellValue(right, column), isDateCol(column.name)) * (sheetSort.direction === "asc" ? 1 : -1);
    });
  const totalPages = paginated ? Math.max(1, Math.ceil(filteredRows.length / pageSize)) : 1;
  const normalizedPage = Math.min(currentPage, totalPages);
  const pageStartIndex = paginated ? (normalizedPage - 1) * pageSize : 0;
  const pagedRows = paginated ? filteredRows.slice(pageStartIndex, pageStartIndex + pageSize) : filteredRows;
  const pageStartRow = filteredRows.length === 0 ? 0 : pageStartIndex + 1;
  const pageEndRow = paginated ? Math.min(pageStartIndex + pageSize, filteredRows.length) : filteredRows.length;

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, imageSrcFilter, data?.rows.length, data?.headers.length, pageSize, paginated, sheetSort]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const minimumBlankRowCount = data && !searchQuery && imageSrcFilter === "all" && !sheetLike && showInlineBlankRows
    ? Math.max(DEFAULT_VISIBLE_SHEET_ROWS - filteredRows.length - removedBlankRows, 0)
    : 0;
  const blankRowCount = data && !searchQuery && imageSrcFilter === "all" && showInlineBlankRows ? minimumBlankRowCount + extraBlankRows : 0;
  const firstBlankSheetRow = data
    ? Math.max(1, ...data.rows.map((row) => Number(row.sheet_row) || 1)) + 1
    : 2;
  const handleCreateInlineBlankRow = () => {
    if (!showInlineBlankRows || !beginAction("addRows")() || !data || visibleHeaders.length === 0 || searchQuery || imageSrcFilter !== "all") return;

    const nextBlankIndex = blankRowCount;
    setExtraBlankRows((count) => count + 1);
    setPendingBlankRowFocus(nextBlankIndex);
  };

  useEffect(() => {
    if (!headerActionsPortalId) {
      setHeaderActionsTarget(null);
      return;
    }
    setHeaderActionsTarget(document.getElementById(headerActionsPortalId));
  }, [headerActionsPortalId]);

  const altColumnsControl = isAltTag && canRead && (embedded || activeTab === "overview" || activeTab === "connection_sheet") ? (
    <FiltersColumnsDropdown config={{
      columns: [...new Set([...(altColumnOrders[altColumnScope] || []), ...sheetColumns.map(column => column.name)])].filter(name => sheetColumns.some(column => column.name === name) && !hiddenColumnNameSet.has(normalizeHeader(name))),
      visibleColumns: renderedColumns.map(column => column.name), disabled: !canManageColumns,
      onToggleColumn: toggleColumn,
      onShowAll: resetColumns,
      onReset: () => { resetColumns(); setAltColumnOrders(previous => ({ ...previous, [altColumnScope]: sheetColumns.map(column => column.name) })); },
      onReorder: (source, target) => { const order = [...new Set([...(altColumnOrders[altColumnScope] || []), ...sheetColumns.map(column => column.name)])]; const from = order.indexOf(source), to = order.indexOf(target); if (from < 0 || to < 0) return; order.splice(from, 1); order.splice(to, 0, source); setAltColumnOrders(previous => ({ ...previous, [altColumnScope]: order })); },
      columnOverrides: altAppearance,
      onUpdateOverride: (name, patch) => setAltColumnOverrides(previous => ({ ...previous, [altColumnScope]: { ...previous[altColumnScope], [name]: { ...previous[altColumnScope]?.[name], ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) } } })),
      canConfigureColumn: name => canEditColumns && !isImageUrlColumn(name) && !isUrlColumn(name),
      onConfigureColumn: canEditColumns ? name => { const column = sheetColumns.find(column => column.name === name); if (column && !isImageUrlColumn(name) && !isUrlColumn(name)) { setIsEditingHeader(column.col_index); setEditHeaderValue(name); } } : undefined,
      onDeleteColumn: name => { if (!hiddenColumns.includes(name)) toggleColumn(name); },
      canAddColumn: canAddColumns,
      onAddColumn: () => { if (!beginAction("addColumns")()) return; setAltNewColumnName(""); setAltNewColumnEmoji(""); setAltNewColumnColor(""); setAltColumnPicker(null); setAltColumnError(""); setAltAddColumnOpen(true); },
    }} />
  ) : null;

  const sharePageToolbar = showHeader && !embedded;
  const altDates = activeTab === "overview" && canOverview && altDateColumn
    ? calendarDateFilters(altDateRange.start, altDateRange.end, (start, end) => {
      setAltDateRange({ start, end }); setCurrentPage(1); setSelectedRowIndices([]);
    }, { allowAll: true, presetsInCalendar: true, ariaLabel: `Filter by ${altDateColumn.name}` })
    : undefined;
  const renderHeaderActions = (table: TableToolbarControls = {}) => (
    <FilterToolbar {...table} {...altDates} updatedAt={lastLoadedAt} columns={altColumnsControl ?? table.columns}
      actions={<button
        disabled={!canLiveSync}
        onClick={() => { if (beginAction("live")()) setIsLive(!isLive); }}
        className={`btn-secondary flex items-center gap-1.5 text-xs ${isLive ? "text-emerald-400 border-emerald-500/20" : "text-dark-text3"
          }`}
        title={isLive ? "Polling is active (every 15s)" : "Auto-sync paused"}
      >
        <span className={`w-1.5 h-1.5 rounded-full ${isLive ? "bg-emerald-400 animate-pulse" : "bg-dark-text3"}`} />
        {isLive ? "Auto-Sync: On" : "Auto-Sync: Off"}
      </button>}
      refresh={{ onRefresh: () => fetchData(false, true), refreshing: isUserFetching, disabled: !canRefresh || !canRead }}
    />
  );

  const content = (
    <>
      {isAltTag && altAddColumnOpen && <Modal title="Add column" width={440} busy={altColumnSaving} formDialog onClose={() => !altColumnSaving && setAltAddColumnOpen(false)}>
        <form className="space-y-4 p-5" onSubmit={async event => {
          event.preventDefault(); if (altColumnSaving || !beginAction("addColumns")()) return;
          const name = altNewColumnName.trim(); if (!name) return;
          const scope = altColumnScope, emoji = altNewColumnEmoji, color = altNewColumnColor;
          const canContinue = beginAction("addColumns"); setAltColumnSaving(true); setAltColumnError("");
          try { await addColumnByName(name); if (!canContinue()) return; if (emoji || color) setAltColumnOverrides(previous => ({ ...previous, [scope]: { ...previous[scope], [name]: { emoji: emoji || undefined, color: color || undefined } } })); setAltAddColumnOpen(false); }
          catch (error: any) { if (canContinue()) setAltColumnError(error?.message || "Could not add column"); }
          finally { setAltColumnSaving(false); }
        }}>
          <label className="block text-xs font-semibold">Column name<input autoFocus required disabled={altColumnSaving} maxLength={120} className="input-field mt-1 w-full" value={altNewColumnName} onChange={event => setAltNewColumnName(event.target.value)} /></label>
          <div className="flex gap-2"><button type="button" className="btn-secondary" onClick={() => setAltColumnPicker(current => current === "emoji" ? null : "emoji")}>{altNewColumnEmoji || "Choose emoji"}</button><button type="button" className="btn-secondary inline-flex items-center gap-2" onClick={() => setAltColumnPicker(current => current === "color" ? null : "color")}><span className="h-4 w-4 rounded border border-dark-border" style={{ backgroundColor: altNewColumnColor || "transparent" }} />Choose color</button></div>
          {altColumnPicker === "emoji" && <EmojiLibraryPicker height={280} onSelect={emoji => { setAltNewColumnEmoji(emoji); setAltColumnPicker(null); }} />}
          {altColumnPicker === "color" && <DraggableColorPicker value={altNewColumnColor || "#6366F1"} onChange={setAltNewColumnColor} />}
          {altColumnError && <p role="alert" className="text-xs text-red-600">{altColumnError}</p>}
          <div className="flex justify-end gap-2"><button type="button" disabled={altColumnSaving} className="btn-secondary" onClick={() => setAltAddColumnOpen(false)}>Cancel</button><button disabled={altColumnSaving || !altNewColumnName.trim()} className="btn-primary">{altColumnSaving ? "Adding..." : "Add column"}</button></div>
        </form>
      </Modal>}
      {embedded && headerActionsTarget ? createPortal(renderHeaderActions(), headerActionsTarget) : null}
      <div className={`${compact ? "" : "p-6"} w-full min-w-0 ${isAltTag ? "max-w-none" : "max-w-[1400px]"}`}>
        <style>{`
        .custom-scrollbar::-webkit-scrollbar {
          height: 6px;
          width: 6px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: rgba(15, 23, 42, 0.3);
          border-radius: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(99, 102, 241, 0.25);
          border-radius: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: rgba(99, 102, 241, 0.45);
        }
      `}</style>

        {/* Page Header */}
        {showHeader && !embedded && (
          <div className="flex items-start mb-6 justify-between">
            <ListingPageTitle><div>
              <PanelTitle className="text-xl font-bold flex items-center gap-2">
                <FileText size={20} className="text-indigo-400" />
                {copy.title}
              </PanelTitle>
              <p className="text-xs text-dark-text3 mt-0.5">
                {copy.description}
              </p>
            </div></ListingPageTitle>

            {!isAltTag && <ListingToolbar><div ref={setTableToolbarTarget} className="flex min-w-0 flex-wrap items-center gap-2" /></ListingToolbar>}
          </div>
        )}

        {/* Tabs Menu */}
        {showInternalTabs && !embedded && !inPanel && (
          <div className="flex gap-4 border-b border-dark-border mb-5">
            {canFeature("overview") && <button
              onClick={() => { if (mountedRef.current && availableTabsRef.current.includes("overview")) setActiveTab("overview"); }}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors ${activeTab === "overview"
                ? "border-dark-accent text-dark-text"
                : "border-transparent text-dark-text3 hover:text-dark-text2"
                }`}
            >
              {overviewTabLabel}
            </button>}
            {canFeature("connection_sheet") && <button
              onClick={() => { if (mountedRef.current && availableTabsRef.current.includes("connection_sheet")) setActiveTab("connection_sheet"); }}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors ${activeTab === "connection_sheet"
                ? "border-dark-accent text-dark-text"
                : "border-transparent text-dark-text3 hover:text-dark-text2"
                }`}
            >
              Connection Sheet
            </button>}
            {canFeature("connection") && <button
              onClick={() => { if (mountedRef.current && availableTabsRef.current.includes("connection")) setActiveTab("connection"); }}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors ${activeTab === "connection"
                ? "border-dark-accent text-dark-text"
                : "border-transparent text-dark-text3 hover:text-dark-text2"
                }`}
            >
              Connection
            </button>}
          </div>
        )}

        {/* Messages */}
        {errorMsg && data && (
          <div className="w-fit max-w-md mx-auto mb-4 px-4 py-2.5 rounded-xl bg-red-500/[0.08] border border-red-500/20 text-[11px] text-red-300 flex items-center gap-2 shadow-lg">
            <AlertTriangle size={12} />
            {errorMsg}
            {canRead && <button type="button" disabled={isFetching} onClick={() => void fetchData()} className="shrink-0 text-dark-accent underline disabled:opacity-50">Retry</button>}
            <button onClick={() => setErrorMsg("")} className="ml-auto text-dark-text3 hover:text-dark-text">✕</button>
          </div>
        )}

        {successMsg && (
          <div className="w-fit max-w-md mx-auto mb-4 px-4 py-2.5 rounded-xl bg-emerald-500/[0.08] border border-emerald-500/20 text-[11px] text-emerald-300 flex items-center gap-2 shadow-lg">
            <CheckCircle2 size={12} />
            {successMsg}
          </div>
        )}

        {/* Tab Content */}
        <PageLoadingBoundary skeletonKey={sheetKey === "alt_tag" ? "alt_tag" : "template_sheet"} tab={activeTab} contentOnly loading={!!activeTab && canRead && !data && (loading || isFetching || !errorMsg)} error={!!errorMsg && !data} name={copy.title} variant="table" columns={skeletonColumns} scope={embedded ? "local" : "page"}>
          {!activeTab ? <div className="rounded-xl border border-dark-border bg-dark-bg2 p-6 text-sm text-dark-text3">No Alt Tag tabs are available for your access.</div> : errorMsg && !data ? (
            <PageLoadError name={copy.title} message={errorMsg} onRetry={() => void fetchData()} retrying={isFetching} />
          ) : !data ? null : (embedded || activeTab === "overview") ? (
            <div>
              {/* Toolbar */}
              <div className="flex flex-col gap-3 mb-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative w-full max-w-xs sm:w-64">
                    <Search size={11} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                    <input
                      type="text"
                      placeholder="Search rows..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="input-field h-9 w-full pl-7 text-xs py-1.5 focus:ring-1 focus:ring-indigo-500/30 focus:border-indigo-500/50"
                    />
                  </div>
                  <div className="relative w-full max-w-[180px] sm:w-44">
                    <CustomDropdown value={imageSrcFilter} onChange={value => setImageSrcFilter(value as "all" | "filled")} options={[{ value: "all", label: "All Image Src" }, { value: "filled", label: "Image Src filled" }]} ariaLabel="Filter Image Src rows" appearance="input" className="tdo-query-controls" portal matchTriggerWidth />
                  </div>
                  {canAddRows && !showInlineBlankRows && (
                    <button
                      type="button"
                      onClick={() => { if (beginAction("addRows")()) setShowAddModal(true); }}
                      className="btn-secondary flex h-9 items-center gap-1.5 text-xs"
                    >
                      <Plus size={12} />
                      Add Row
                    </button>
                  )}
                  {!isAltTag && (
                    <ColumnVisibilityMenu menu="template-sheet" disabled={!canManageColumns} columns={sheetColumns.map(col => ({ key: col.name, label: col.name }))} isVisible={key => !hiddenColumns.includes(key)} onToggle={toggleColumn} onReset={resetColumns} />
                  )}
                </div>
                <div className="flex items-center gap-3 self-end lg:self-auto">
                  {allowBulkEdit && (
                    <button
                      type="button"
                      onClick={handleOpenBulkEdit}
                      disabled={!canEditSheet || selectedRowIndices.length === 0}
                      className={`flex items-center gap-1.5 text-xs px-3.5 py-1.5 rounded-lg font-sans font-semibold transition-all border border-transparent ${selectedRowIndices.length > 0
                          ? "bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg hover:shadow-indigo-500/20 cursor-pointer"
                          : "bg-dark-bg3 text-dark-text3 border-dark-border cursor-not-allowed opacity-50"
                        }`}
                    >
                      <Pencil size={12} />
                      Work Tab {selectedRowIndices.length > 0 ? `(${selectedRowIndices.length})` : ""}
                    </button>
                  )}
                  {data && (
                    <span className="text-[10px] text-dark-text3">
                      {paginated
                        ? `Showing ${pageStartRow}-${pageEndRow} of ${filteredRows.length} row${filteredRows.length !== 1 ? "s" : ""}`
                        : `Showing ${filteredRows.length} row${filteredRows.length !== 1 ? "s" : ""}`}
                    </span>
                  )}
                </div>
              </div>

              {/* Table Container */}
              {data && sheetColumns.length > 0 ? (
                <div className="card w-full min-w-0 p-0 border-dark-border overflow-hidden relative">
                  {tabsList.length > 1 && (
                    <div className="bg-dark-bg2/90 border-b border-dark-border px-5 py-2 flex items-center justify-between select-none">
                      <span className="text-[10px] font-bold text-dark-text3 uppercase tracking-wider font-sans">Active Sheet Tab</span>
                      {renderGoogleSubTabs()}
                    </div>
                  )}
                  <div className="relative">

                    <div className={isAltTag ? "w-full min-w-0 overflow-auto max-h-[calc(100dvh-260px)] custom-scrollbar" : "overflow-x-auto max-h-[600px] custom-scrollbar"}>
                      <SheetOverviewTable id="TemplateSheetPage-1" pinScope={altColumnScope + ":overview"} columns={[{ key: "__row", label: "Row" }, ...(allowBulkEdit ? [{ key: "__select", label: "Select" }] : []), ...renderedColumns.map(column => ({ key: String(column.col_index), label: column.name }))]} enhanced={isAltTag} order={renderedColumns.map(column => column.name)} onOrderChange={keys => setAltColumnOrders(previous => ({ ...previous, [altColumnScope]: keys.filter(key => sheetColumns.some(column => column.name === key)) }))}><table className="w-full text-left border-separate border-spacing-0 text-xs" style={isAltTag ? { minWidth: Math.max(640, renderedColumns.length * 180 + 80) } : undefined}>
                        <thead>
                          {showColumnLetters && (
                            <tr className="bg-dark-bg2 border-b-2 border-dark-border">
                              {/* Sticky Row column header */}
                              <th className="sticky left-0 bg-dark-bg2 z-20 py-2 px-4 font-semibold text-dark-text3 uppercase tracking-wider w-16 select-none border-r border-dark-border shadow-[2px_0_5px_-2px_rgba(0,0,0,0.3)]">
                              </th>
                              {allowBulkEdit && (
                                <th className="py-2 px-3 w-12 text-center select-none bg-dark-bg2 border-b border-dark-border">
                                </th>
                              )}
                              {renderedColumns.map((col) => (
                                <th
                                  key={`letter-${col.col_index}`}
                                  className="py-2 px-4 text-center font-semibold text-[10px] text-dark-text3 uppercase tracking-wider min-w-[150px] whitespace-nowrap"
                                >
                                  {columnLabel(col)}
                                </th>
                              ))}
                              {canAddColumns && (
                                <th className="py-2 px-3 w-12 text-center select-none whitespace-nowrap" />
                              )}
                            </tr>
                          )}
                          <tr className="bg-dark-bg2 border-b-2 border-dark-border">
                            {/* Sticky Row column header */}
                            <th className="sticky left-0 bg-dark-bg2 z-20 py-3 px-4 font-semibold text-dark-text3 uppercase tracking-wider w-16 select-none border-r border-dark-border shadow-[2px_0_5px_-2px_rgba(0,0,0,0.3)]">
                              Row
                            </th>
                            {allowBulkEdit && (
                              <th className="py-3 px-3 w-12 text-center select-none whitespace-nowrap bg-dark-bg2 border-b border-dark-border">
                                <input
                                  type="checkbox"
                                  checked={pagedRows.length > 0 && pagedRows.every(r => selectedRowIndices.includes(r.sheet_row))}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    if (checked) {
                                      setSelectedRowIndices((prev) => {
                                        const pageIndices = pagedRows.map((r) => r.sheet_row);
                                        const newIndices = [...prev];
                                        pageIndices.forEach((idx) => {
                                          if (!newIndices.includes(idx)) newIndices.push(idx);
                                        });
                                        return newIndices;
                                      });
                                    } else {
                                      setSelectedRowIndices((prev) => {
                                        const pageIndices = pagedRows.map((r) => r.sheet_row);
                                        return prev.filter((idx) => !pageIndices.includes(idx));
                                      });
                                    }
                                  }}
                                  className="rounded border-dark-border bg-dark-bg3 text-indigo-500 focus:ring-indigo-500 focus:ring-offset-dark-bg h-4 w-4 cursor-pointer"
                                />
                              </th>
                            )}
                            {renderedColumns.map((col) => {
                              const h = col.name;
                              const colIdx = col.col_index;
                              const isProtectedHeader = isImageUrlColumn(h) || isUrlColumn(h);

                              return (
                                <th
                                  key={`header-${colIdx}`}
                                  data-col={h}
                                  style={isAltTag && altAppearance[h]?.color ? { backgroundColor: `${altAppearance[h].color}25` } : undefined}
                                  className="py-3 px-4 font-semibold text-dark-text3 uppercase tracking-wider min-w-[150px] relative whitespace-nowrap"
                                >
                                  {canEditColumns && isEditingHeader === colIdx ? (
                                    <div className="flex items-center gap-1 min-w-[120px]">
                                      <input
                                        ref={headerInputRef}
                                        type="text"
                                        value={editHeaderValue}
                                        onChange={(e) => setEditHeaderValue(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") handleSaveHeader(colIdx);
                                          else if (e.key === "Escape") setIsEditingHeader(null);
                                        }}
                                        disabled={savingHeader}
                                        className="bg-dark-bg3 border border-dark-accent/50 text-dark-text rounded-md px-1.5 py-0.5 text-xs outline-none w-full font-normal normal-case"
                                      />
                                      <button
                                        onClick={() => handleSaveHeader(colIdx)}
                                        className="p-0.5 rounded text-emerald-400 hover:bg-emerald-500/10"
                                        title="Save title"
                                      >
                                        <Check size={12} />
                                      </button>
                                      <button
                                        onClick={() => setIsEditingHeader(null)}
                                        className="p-0.5 rounded text-red-400 hover:bg-red-500/10"
                                        title="Cancel"
                                      >
                                        <X size={12} />
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="flex items-center justify-between gap-2 group/header">
                                      {isAltTag ? <ProductTableSortButton direction={sheetSort?.column === colIdx ? sheetSort.direction : undefined} onSort={() => setSheetSort(previous => ({ column: colIdx, direction: previous?.column === colIdx && previous.direction === "asc" ? "desc" : "asc" }))}>{h}</ProductTableSortButton> : <span className="truncate leading-4">{h}</span>}
                                      {(canEditColumns || canDeleteColumns) && !isProtectedHeader && (
                                        <div className="hidden shrink-0 items-center gap-1 group-hover/header:flex">
                                          <button
                                            disabled={!canEditColumns}
                                            onClick={() => {
                                              if (!beginAction("editColumns")()) return;
                                              setIsEditingHeader(colIdx);
                                              setEditHeaderValue(h);
                                            }}
                                            className="p-0.5 text-dark-text3 hover:text-indigo-400 transition-colors"
                                            title="Edit column header"
                                          >
                                            <Pencil size={10} />
                                          </button>
                                          <button
                                            disabled={!canDeleteColumns}
                                            onClick={() => {
                                              if (!beginAction("deleteColumns")()) return;
                                              setDeletingColIdx(colIdx);
                                              setDeletingColName(h);
                                            }}
                                            className="p-0.5 text-dark-text3 hover:text-red-455 transition-colors"
                                            title="Delete column"
                                          >
                                            <Trash2 size={10} />
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </th>
                              );
                            })}
                            {canAddColumns && (
                              <AddColumnHeader
                                canEdit={canAddColumns}
                                sourceKey={`${sheetKey}:${selectedGoogleTab}:${auth.user?.id}:${activeTab}`}
                                onAdd={addColumnByName}
                                onError={message => { if (beginAction("addColumns")()) setErrorMsg(message); }}
                                onStart={() => { if (beginAction("addColumns")()) setErrorMsg(""); }}
                                thClassName="py-3 px-3 text-right select-none whitespace-nowrap"
                                inputClassName="w-40 rounded-md border border-indigo-500/70 bg-dark-bg3 px-2 py-1 text-[10px] font-semibold normal-case text-dark-text outline-none focus:border-indigo-400 disabled:opacity-60"
                              />
                            )}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-dark-border/50">
                          {pagedRows.map((row) => {
                            const isDeletingRow = deletingRowIndex === row.sheet_row;

                            return (
                              <tr
                                key={row.sheet_row}
                                className={`hover:bg-dark-bg3/50 hover:shadow-[inset_3px_0_0_0_#6366f1] transition-all duration-200 group ${isDeletingRow ? "opacity-60" : ""
                                  }`}
                              >
                                {/* Sticky Row cell */}
                                <td className="sticky left-0 bg-dark-bg/95 backdrop-blur-sm z-10 py-2 px-3 font-bold text-dark-text3 select-none border-r border-dark-border/50 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.3)]">
                                  <div className="flex items-center justify-between gap-2">
                                    <span>{row.sheet_row}</span>
                                    {canDeleteRows && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleRemoveRow(row.sheet_row);
                                        }}
                                        disabled={deletingRowIndex !== null}
                                        className="inline-flex h-5 w-5 items-center justify-center rounded border border-red-500/25 bg-red-500/10 text-red-300 opacity-70 transition-all hover:bg-red-500/20 hover:text-red-200 hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
                                        title="Remove row"
                                      >
                                        <Minus size={12} />
                                      </button>
                                    )}
                                  </div>
                                </td>
                                {allowBulkEdit && (
                                  <td className="py-2 px-3 text-center whitespace-nowrap border-b border-dark-border/50">
                                    <input
                                      type="checkbox"
                                      checked={selectedRowIndices.includes(row.sheet_row)}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        setSelectedRowIndices((prev) => {
                                          if (checked) {
                                            return [...prev, row.sheet_row];
                                          } else {
                                            return prev.filter((idx) => idx !== row.sheet_row);
                                          }
                                        });
                                      }}
                                      className="rounded border-dark-border bg-dark-bg3 text-indigo-500 focus:ring-indigo-500 focus:ring-offset-dark-bg h-4 w-4 cursor-pointer"
                                    />
                                  </td>
                                )}
                                {renderedColumns.map((col) => {
                                  const h = col.name;
                                  const colIdx = col.col_index;
                                  const cellValue = getRowCellValue(row, col);
                                  const isSavingCell = savingCellKey === `${row.sheet_row}:${colIdx}`;
                                  const isImageCell = isImageUrlColumn(h);
                                  const isLinkCell = isUrlColumn(h);
                                  const adminUrl = isProductIdColumn(h) ? String(row.__admin_url || "") : "";
                                  const variantAdminUrl = isVariantIdColumn(h) ? String(row.__variant_admin_url || "") : "";
                                  const cellKey = `${row.sheet_row}:${colIdx}`;
                                  const isVisualCell = isImageCell || isLinkCell;
                                  const isEditingVisualCell = editingVisualCellKey === cellKey;
                                  const shouldShowVisualInput = canEditCells && isVisualCell && (!cellValue.trim() || isEditingVisualCell);
                                  const inputElement = (
                                    <input
                                      type="text"
                                      autoFocus={isEditingVisualCell}
                                      value={cellValue}
                                      title={cellValue}
                                      onFocus={() => setActiveCellKey(cellKey)}
                                      onChange={(e) => handleCellValueChange(row.sheet_row, col, e.target.value)}
                                      onBlur={(e) => {
                                        setActiveCellKey(null);
                                        setEditingVisualCellKey((current) => (current === cellKey ? null : current));
                                        handleSaveCell(row.sheet_row, colIdx, h, e.currentTarget.value);
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.currentTarget.blur();
                                        } else if (e.key === "Escape" && isEditingVisualCell) {
                                          setEditingVisualCellKey(null);
                                          e.currentTarget.blur();
                                        }
                                      }}
                                      disabled={isSavingCell || isDeletingRow}
                                      className="h-7 w-full min-w-[120px] rounded-md border border-transparent bg-transparent px-2 text-xs text-dark-text outline-none transition-colors hover:border-dark-border hover:bg-dark-bg3/40 focus:border-indigo-500/50 focus:bg-dark-bg3 disabled:opacity-70"
                                    />
                                  );

                                  return (
                                    <td
                                      key={`cell-${row.sheet_row}-${colIdx}`}
                                      style={isAltTag && altAppearance[h]?.color ? { backgroundColor: `${altAppearance[h].color}25` } : undefined}
                                      className={`py-2 px-4 text-center font-medium text-dark-text leading-snug whitespace-nowrap ${isImageCell ? "min-w-[76px]" : ""
                                        } ${isLinkCell ? "min-w-[72px]" : ""}`}
                                    >
                                      {shouldShowVisualInput ? (
                                        inputElement
                                      ) : isImageCell ? (
                                        <div className="group/cell inline-flex items-center gap-2">
                                          <TemplateSheetImageCell src={cellValue} canOpen={canViewImage} onOpen={src => { if (beginAction("image")()) setLightboxImage(src); }} />
                                          {canEditCells && (
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                if (!beginAction("edit")()) return;
                                                setEditingVisualCellKey(cellKey);
                                              }}
                                              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3 opacity-0 transition-all hover:border-indigo-500/40 hover:text-indigo-300 group-hover/cell:opacity-100"
                                              title="Edit image URL"
                                            >
                                              <Pencil size={11} />
                                            </button>
                                          )}
                                        </div>
                                      ) : (adminUrl || variantAdminUrl) && cellValue.trim() ? (
                                        <a
                                          href={adminUrl || variantAdminUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          className="inline-flex max-w-[180px] items-center gap-1 truncate text-xs font-semibold text-indigo-500 transition-colors hover:text-indigo-400"
                                          title={adminUrl || variantAdminUrl}
                                        >
                                          <span className="truncate">{cellValue}</span>
                                          <ExternalLink size={11} className="shrink-0 opacity-70" />
                                        </a>
                                      ) : isLinkCell ? (
                                        isHttpUrl(cellValue) ? (
                                          <div className="group/cell inline-flex items-center gap-2">
                                            <a
                                              href={cellValue}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              onClick={(e) => e.stopPropagation()}
                                              className="inline-flex max-w-[240px] items-center gap-1 truncate text-xs font-semibold text-indigo-400 transition-colors hover:text-indigo-300"
                                              title={cellValue}
                                            >
                                              <span className="truncate">{formatDisplayUrl(cellValue)}</span>
                                              <ExternalLink size={11} className="shrink-0 opacity-70" />
                                            </a>
                                            {canEditCells && (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.preventDefault();
                                                  e.stopPropagation();
                                                  if (!beginAction("edit")()) return;
                                                  setEditingVisualCellKey(cellKey);
                                                }}
                                                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3 opacity-0 transition-all hover:border-indigo-500/40 hover:text-indigo-300 group-hover/cell:opacity-100"
                                                title="Edit URL"
                                              >
                                                <Pencil size={11} />
                                              </button>
                                            )}
                                          </div>
                                        ) : (
                                          canEditCells ? inputElement : <span className="text-[11px] text-dark-text3">-</span>
                                        )
                                      ) : canEditCells ? (
                                        inputElement
                                      ) : (
                                        <span className="block truncate max-w-[280px]" title={cellValue}>{cellValue || "-"}</span>
                                      )}
                                    </td>
                                  );
                                })}
                                {canAddColumns && <td className="py-3 px-3 w-12" />}
                              </tr>
                            );
                          })}

                          {blankRowCount > 0 &&
                            Array.from({ length: blankRowCount }).map((_, blankIdx) => {
                              const draft = blankRowDrafts[blankIdx] || {};
                              const isSavingBlankRow = savingBlankRowIndex === blankIdx;

                              return (
                                <tr
                                  key={`blank-row-${blankIdx}`}
                                  className="group bg-dark-bg/35 hover:bg-dark-bg3/50 transition-colors duration-200"
                                >
                                  <td className="sticky left-0 bg-dark-bg/95 backdrop-blur-sm z-10 py-2 px-3 font-bold text-dark-text3/70 select-none border-r border-dark-border/50 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.3)]">
                                    <div className="flex items-center justify-between gap-2">
                                      <span>{firstBlankSheetRow + blankIdx}</span>
                                      {canAddRows && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleRemoveBlankRow(blankIdx);
                                          }}
                                          disabled={isSavingBlankRow}
                                          className="inline-flex h-5 w-5 items-center justify-center rounded border border-red-500/25 bg-red-500/10 text-red-300 opacity-70 transition-all hover:bg-red-500/20 hover:text-red-200 hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
                                          title="Remove blank row"
                                        >
                                          <Minus size={12} />
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                  {renderedColumns.map((col) => {
                                    const h = col.name;
                                    const key = columnKey(col);
                                    return (
                                      <td key={`blank-${blankIdx}-${col.col_index}`} className="py-2 px-4 text-center text-dark-text2 whitespace-nowrap">
                                        {canAddRows ? (
                                          <input
                                            ref={(node) => {
                                              blankInputRefs.current[`${blankIdx}:${key}`] = node;
                                            }}
                                            type="text"
                                            value={draft[key] || ""}
                                            onFocus={() => setActiveCellKey(`blank:${blankIdx}:${key}`)}
                                            onChange={(e) => handleBlankRowChange(blankIdx, col, e.target.value)}
                                            onBlur={() => {
                                              setActiveCellKey(null);
                                              handleBlankRowCommit(blankIdx);
                                            }}
                                            onKeyDown={(e) => {
                                              if (e.key === "Enter") {
                                                e.currentTarget.blur();
                                              }
                                            }}
                                            disabled={isSavingBlankRow}
                                            className="h-7 w-full min-w-[120px] rounded-md border border-transparent bg-transparent px-2 text-xs text-dark-text outline-none transition-colors placeholder:text-dark-text3/40 hover:border-dark-border hover:bg-dark-bg3/40 focus:border-indigo-500/50 focus:bg-dark-bg3"
                                          />
                                        ) : (
                                          <span className="block h-7" />
                                        )}
                                      </td>
                                    );
                                  })}
                                  {canAddColumns && <td className="py-2 px-3 w-12" />}
                                </tr>
                              );
                            })}

                          {filteredRows.length === 0 && (searchQuery || imageSrcFilter !== "all" || hasAltDateRange) && (
                            <tr>
                              <td
                                colSpan={renderedColumns.length + (canAddColumns ? 2 : 1) + (allowBulkEdit ? 1 : 0)}
                                className="py-12 text-center text-dark-text3 text-xs"
                              >
                                No matching records found for current filters.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table></SheetOverviewTable>
                    </div>
                    {showInlineBlankRows && canAddRows && !searchQuery && imageSrcFilter === "all" && (
                      <div className="flex shrink-0 justify-start border-t border-dark-border bg-dark-bg2 px-4 py-2.5">
                        <button
                          type="button"
                          onClick={handleCreateInlineBlankRow}
                          className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/25 bg-indigo-500/10 px-3 py-1.5 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/20 hover:text-indigo-200 transition-colors"
                        >
                          <Plus size={12} /> Add row
                        </button>
                      </div>
                    )}

                    {paginated && filteredRows.length > pageSize && (
                      <div className="flex items-center justify-between border-t border-dark-border bg-dark-bg2/70 px-4 py-3 text-[11px] text-dark-text3">
                        <span>Page {normalizedPage} of {totalPages}</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                            disabled={normalizedPage <= 1}
                            className="tdo-pager-btn"
                          >
                            Previous
                          </button>
                          <button
                            type="button"
                            onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                            disabled={normalizedPage >= totalPages}
                            className="tdo-pager-btn"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

              ) : (
                <div className="card p-8 text-center text-dark-text3 text-xs">
                  No columns or headers defined in the Google Sheet.
                </div>
              )}
            </div>
          ) : activeTab === "connection_sheet" ? (
            <div className="card p-0 border-dark-border overflow-hidden relative">
              <div className="bg-dark-bg2/90 border-b border-dark-border px-5 py-2 flex items-center justify-between gap-2 select-none">
                <div className="flex items-center gap-2">
                  <Info size={14} className="text-indigo-400" />
                  <h4 className="text-xs font-bold text-dark-text">{copy.connectionSheetTitle}</h4>
                </div>
                {renderGoogleSubTabs()}
              </div>
              <div className="relative">

                {data && (
                  <div className="overflow-x-auto custom-scrollbar">
                    <ColorableTable id="TemplateSheetPage-2"><PinnableTable toolbarTableId={isAltTag ? "TemplateSheetPage-2" : undefined} toolbarLabel={isAltTag ? copy.connectionSheetTitle : undefined} pinScope={altColumnScope + ":connection"} columns={[{ key: "__row", label: "Row" }, ...renderedColumns.map(column => ({ key: String(column.col_index), label: column.name }))]} className="w-full text-left text-xs">
                      <thead>
                        <tr className="bg-dark-bg2">
                          <th className="py-3 px-6 font-semibold text-dark-text3 uppercase tracking-wider w-36 select-none border-r border-dark-border bg-dark-bg2">
                            Row
                          </th>
                          {renderedColumns.map((col) => (
                            <th key={`connection-header-${col.col_index}`} className="py-3 px-6 font-semibold text-dark-text3 uppercase tracking-wider min-w-[150px] whitespace-nowrap">
                              {col.name}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        <tr className="hover:bg-dark-bg3/50 transition-colors duration-150">
                          <td className="py-3.5 px-6 font-bold text-dark-text select-none border-r border-dark-border/50 bg-dark-bg2/40">
                            Connection
                          </td>
                          {renderedColumns.map((col) => (
                            <td key={`connection-source-${col.col_index}`} className="py-3.5 px-6 text-dark-text2 font-semibold whitespace-nowrap">
                              Google Sheets API
                            </td>
                          ))}
                        </tr>
                        <tr className="hover:bg-dark-bg3/50 transition-colors duration-150">
                          <td className="py-3.5 px-6 font-bold text-dark-text select-none border-r border-dark-border/50 bg-dark-bg2/40">
                            Updated At
                          </td>
                          {renderedColumns.map((col) => (
                            <td key={`connection-updated-${col.col_index}`} className="py-3.5 px-6 text-dark-text2 whitespace-nowrap">
                              {lastLoadedAt
                                ? lastLoadedAt.toLocaleString("en-US", {
                                  month: "short",
                                  day: "numeric",
                                  hour: "numeric",
                                  minute: "2-digit",
                                  hour12: true,
                                })
                                : "Loading..."}
                            </td>
                          ))}
                        </tr>
                      </tbody>
                    </PinnableTable></ColorableTable>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Connection Tab */
            <div className="max-w-[700px]">
              {/* Section banner */}
              <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3 mb-5">
                <Info size={16} className="text-indigo-400 mt-0.5 shrink-0" />
                <div>
                  <h4 className="text-sm font-semibold text-indigo-400 font-sans tracking-wide">
                    Live Google Sheet Sync
                  </h4>
                  <p className="text-xs text-dark-text3 mt-1 leading-relaxed">
                    This page utilizes the system's Google Workspace integration to establish a live connection to the specified tracker sheet. Edits saved here are pushed immediately to Google Sheets. Polling ensures sheets edits show up instantly.
                  </p>
                </div>
              </div>

              {/* Connection Card (mirrors existing ConnectionsPage UI) */}
              {data && (
                <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-9 h-9 rounded-lg flex items-center justify-center border bg-emerald-500/10 text-emerald-300 border-emerald-500/20">
                        <FileText size={16} />
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-sm font-bold text-dark-text truncate">Google Sheets API</h4>
                        <p className="text-[11px] text-dark-text3">{copy.connectionSubtitle}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 border text-[11px] px-2.5 py-1 rounded-full font-bold shrink-0 bg-emerald-500/10 text-emerald-300 border-emerald-500/20">
                      <span className="w-1.5 h-1.5 rounded-full bg-current" />
                      Configured
                    </div>
                  </div>

                  <p className="text-xs text-dark-text3 mb-4 leading-relaxed">
                    {copy.connectionDescription}
                  </p>

                  <div className="mb-4">
                    <div className="text-[11px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                    <div className="flex flex-wrap gap-1.5">
                      {copy.usedIn.map((item) => (
                        <span
                          key={item}
                          className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2"
                        >
                          {item}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="border-t border-dark-border/40 pt-3 space-y-2 text-xs">
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3 font-sans">{copy.connectionLinkLabel}</span>
                      <a
                        href={`https://docs.google.com/spreadsheets/d/${data.spreadsheet_id}/edit#gid=0`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-emerald-400 hover:text-emerald-300 font-semibold flex items-center gap-1 underline transition-colors"
                      >
                        Open <ExternalLink size={10} />
                      </a>
                    </div>
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3 font-sans">Spreadsheet ID:</span>
                      <span className="text-dark-text2 font-semibold text-right font-mono truncate max-w-[200px]">
                        {data.spreadsheet_id}
                      </span>
                    </div>
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3 font-sans">Sheet Tab Name:</span>
                      <span className="text-dark-text2 font-semibold text-right">{data.sheet_name}</span>
                    </div>
                    {createdDate && (
                      <div className="flex justify-between items-center gap-3">
                        <span className="text-dark-text3 font-sans">Created At:</span>
                        <span className="text-dark-text2 font-semibold text-right">{createdDate}</span>
                      </div>
                    )}
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3 font-sans">Config env:</span>
                      <span className="text-dark-text2 font-semibold text-right font-mono">
                        {copy.configEnvName}
                      </span>
                    </div>
                  </div>

                  {renderConnectionExtra && (
                    <div className="border-t border-dark-border/40 pt-4 mt-4">
                      {renderConnectionExtra()}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

        </PageLoadingBoundary>

        {/* Add Row Modal */}
        {canAddRows && showAddModal && data && (
          <PageOverlay><div className="fixed inset-0 bg-dark-bg/85 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="card w-full max-w-md border-dark-border shadow-2xl relative">
              <button
                onClick={() => setShowAddModal(false)}
                className="absolute right-3.5 top-3.5 text-dark-text3 hover:text-dark-text"
              >
                <X size={16} />
              </button>

              <h3 className="text-sm font-bold text-dark-text mb-1 flex items-center gap-2">
                <Plus size={16} className="text-indigo-400" />
                Add Row to {storageLabel}
              </h3>
              <p className="text-xs text-dark-text3 mb-4">
                Enter cell values for each column. Appends to bottom of sheet.
              </p>

              <form onSubmit={handleAddRowSubmit} className="space-y-3.5">
                <div className="flex items-center justify-between gap-3">
                  <label className="text-[11px] font-semibold text-dark-text2">Rows to add</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={newRowCount}
                    onChange={event => setNewRowCount(Math.max(1, Math.min(100, Number(event.target.value) || 1)))}
                    className="input-field w-20 text-xs"
                  />
                </div>
                <div className="max-h-[300px] overflow-y-auto space-y-3 pr-1">
                  {renderedColumns.map((col) => {
                    const h = col.name;
                    const key = columnKey(col);
                    const label = h || columnLabel(col);
                    return (
                      <div key={`add-row-${col.col_index}`} className="flex flex-col gap-1.5">
                        <label className="text-[11px] font-semibold text-dark-text2 tracking-wide">
                          {label}
                        </label>
                        <input
                          type="text"
                          value={newRowValues[key] || ""}
                          onChange={(e) =>
                            setNewRowValues({ ...newRowValues, [key]: e.target.value })
                          }
                          placeholder={`Enter ${label.toLowerCase()}...`}
                          className="input-field w-full text-xs"
                        />
                      </div>
                    );
                  })}
                </div>

                <div className="flex justify-end gap-2 border-t border-dark-border pt-3.5">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="btn-secondary"
                    disabled={addingRow}
                  >
                    Cancel
                  </button>
                  <button aria-busy={Boolean(addingRow)}
                    type="submit"
                    className="btn-primary flex items-center gap-1.5"
                    disabled={addingRow}
                  >
                    {addingRow ? (
                      <>
                        <RefreshCw size={11} /> Saving…
                      </>
                    ) : (
                      <>{Boolean(addingRow) ? "Adding…" : "Add Row"}</>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div></PageOverlay>
        )}

        {/*
                        <RefreshCw size={11} /> Adding…
        */}
        {/* Delete Column Confirmation Modal */}
        {canDeleteColumns && deletingColIdx !== null && (
          <PageOverlay><div className="fixed inset-0 bg-dark-bg/85 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="card w-full max-w-sm border-red-500/20 shadow-2xl relative">
              <button
                onClick={() => setDeletingColIdx(null)}
                className="absolute right-3.5 top-3.5 text-dark-text3 hover:text-dark-text"
              >
                <X size={16} />
              </button>

              <h3 className="text-sm font-bold text-red-400 mb-1 flex items-center gap-2">
                <Trash2 size={16} />
                Delete Column?
              </h3>
              <p className="text-xs text-dark-text3 mb-4">
                Are you sure you want to delete the column <strong>"{deletingColName}"</strong>? This will permanently remove the column and all of its data.
              </p>

              <div className="flex justify-end gap-2 border-t border-dark-border pt-3.5">
                <button
                  type="button"
                  onClick={() => setDeletingColIdx(null)}
                  className="btn-secondary"
                  disabled={deletingCol}
                >
                  Cancel
                </button>
                <button aria-busy={Boolean(deletingCol)}
                  type="button"
                  onClick={handleDeleteColConfirm}
                  className="bg-red-500 hover:bg-red-650 text-white font-semibold text-xs px-4 py-1.5 rounded-lg border border-red-600 transition-colors flex items-center gap-1.5"
                  disabled={deletingCol}
                >
                  {deletingCol ? (
                    <>
                      <RefreshCw size={11} /> Deleting…
                    </>
                  ) : (
                    <>{Boolean(deletingCol) ? "Deleting…" : "Delete Column"}</>
                  )}
                </button>
              </div>
            </div>
          </div></PageOverlay>
        )}

        {/* Bulk Edit Modal */}
        {canEditSheet && isBulkEditModalOpen && (
          <PageOverlay><div className="fixed inset-0 bg-dark-bg/85 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="card w-full max-w-[95vw] lg:max-w-6xl border-indigo-500/20 shadow-2xl relative flex flex-col h-[75vh] max-h-[90vh] overflow-hidden bg-dark-bg">
              <button
                onClick={() => setIsBulkEditModalOpen(false)}
                className="absolute right-4 top-4 text-dark-text3 hover:text-dark-text"
              >
                <X size={16} />
              </button>

              <div className="mb-4 shrink-0 pr-8 flex items-start justify-between">
                <div>
                  <h3 className="text-sm font-bold text-indigo-400 mb-1 flex items-center gap-2">
                    <Pencil size={16} />
                    Bulk Edit Selected Rows
                  </h3>
                  <p className="text-xs text-dark-text3">
                    Modify the fields below for the {selectedRowIndices.length} selected row{selectedRowIndices.length !== 1 ? "s" : ""}. Changes are saved instantly to Google Sheets.
                  </p>
                </div>
                <ColumnVisibilityMenu menu="template-sheet-bulk" disabled={!canManageColumns} columns={sheetColumns.map(col => ({ key: col.name, label: col.name }))} isVisible={key => !hiddenBulkColumns.includes(key)} onToggle={toggleBulkColumn} onReset={resetBulkColumns} />
              </div>

              {/* Scrollable Table Content */}
              <div className="overflow-auto flex-1 custom-scrollbar border border-dark-border/60 rounded-xl bg-dark-bg2/40">
                <ColorableTable id="TemplateSheetPage-3"><table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-dark-bg2 border-b-2 border-dark-border text-[10px] font-semibold text-dark-text3 uppercase tracking-wider sticky top-0 z-20">
                      <th className="py-2.5 px-3 w-16 text-center bg-dark-bg2 select-none border-r border-dark-border">Row</th>
                      <th className="py-2.5 px-2 w-10 text-center bg-dark-bg2 select-none"></th>
                      {renderedBulkColumns.map((col) => {
                        const isProtected = isImageUrlColumn(col.name) || isUrlColumn(col.name);
                        return (
                          <th key={col.col_index} className="py-2.5 px-3 min-w-[180px] whitespace-nowrap bg-dark-bg2 select-none">
                            {col.name} {isProtected && <span className="text-[9px] lowercase font-normal text-dark-text3">(visual link)</span>}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedRowIndices.map((rowNum) => {
                      return (
                        <tr key={rowNum} className="border-b border-dark-border/50 hover:bg-dark-bg3/50">
                          <td className="py-2 px-3 text-center text-xs font-bold text-indigo-400 bg-dark-bg2/60 border-r border-dark-border/50 select-none">
                            {rowNum}
                          </td>
                          <td className="py-2 px-2 text-center select-none">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRowIndices((prev) => {
                                  const next = prev.filter((idx) => idx !== rowNum);
                                  if (next.length === 0) setIsBulkEditModalOpen(false);
                                  return next;
                                });
                              }}
                              className="text-dark-text3 hover:text-red-400 hover:bg-red-500/10 p-1 rounded-md transition-all duration-150"
                              title="Deselect row from bulk edit"
                              disabled={savingBulkEdit}
                            >
                              <X size={12} />
                            </button>
                          </td>
                          {renderedBulkColumns.map((col) => {
                            const isDate = isDateCol(col.name);
                            return (
                              <td key={col.col_index} className="py-2 px-3">
                                {isDate ? (
                                  <input
                                    type="datetime-local"
                                    className="bg-dark-bg3 border border-dark-border/70 rounded-md px-2.5 py-1 text-xs text-dark-text outline-none focus:border-indigo-500/60 focus:ring-1 focus:ring-indigo-500/20 cursor-pointer w-full scheme-dark font-sans"
                                    value={parseDateToInputFormat(bulkEditValues[rowNum]?.[col.col_index] ?? "")}
                                    onChange={(e) => {
                                      const sheetVal = formatInputToSheetDate(e.target.value);
                                      handleBulkEditValueChange(rowNum, col.col_index, sheetVal);
                                    }}
                                    disabled={savingBulkEdit}
                                  />
                                ) : (
                                  <input
                                    type="text"
                                    className="bg-dark-bg3 border border-dark-border/70 rounded-md px-2.5 py-1 text-xs text-dark-text outline-none focus:border-indigo-500/60 focus:ring-1 focus:ring-indigo-500/20 w-full"
                                    value={bulkEditValues[rowNum]?.[col.col_index] ?? ""}
                                    onChange={(e) => handleBulkEditValueChange(rowNum, col.col_index, e.target.value)}
                                    disabled={savingBulkEdit}
                                  />
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table></ColorableTable>
              </div>

              {/* Action Buttons */}
              <div className="flex justify-end gap-2 border-t border-dark-border pt-4 mt-4 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsBulkEditModalOpen(false)}
                  className="btn-secondary"
                  disabled={savingBulkEdit}
                >
                  Cancel
                </button>
                <button aria-busy={Boolean(savingBulkEdit)}
                  type="button"
                  onClick={handleSaveBulkEdit}
                  className="btn-primary flex items-center gap-1.5"
                  disabled={savingBulkEdit}
                >
                  {savingBulkEdit ? (
                    <>
                      <RefreshCw size={11} /> Saving Changes…
                    </>
                  ) : (
                    <>{Boolean(savingBulkEdit) ? "Saving…" : "Save Changes"}</>
                  )}
                </button>
              </div>
            </div>
          </div></PageOverlay>
        )}

        {canViewImage && lightboxImage && (!isAltTag || activeTab === "overview") && (
          <PreviewLightbox
            url={lightboxImage}
            filename={copy.lightboxFilename}
            onClose={() => setLightboxImage(null)}
          />
        )}
      </div >
    </>
  );
  return sharePageToolbar ? <TableControlsWorkspace key={activeTab} scope={`${isAltTag ? "alt-tag" : sheetKey}.${activeTab}`} toolbarTarget={isAltTag ? undefined : tableToolbarTarget} renderToolbar={renderHeaderActions}>{content}</TableControlsWorkspace> : content;
}
