import { PanelTitle } from "../components/products/PanelTitle";
import { ColumnVisibilityMenu } from "../components/table/ColumnVisibilityMenu";

import { ProductTableView as ColorableTable } from "../components/table/ProductTableView";
import { TableControlsWorkspace } from "../components/custom-pages/Filters";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import { PageOverlay } from "../components/ui/PageOverlay";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrdersToolbar as InventoryToolbar, OrdersPageTitle as InventoryPageTitle } from "../components/orders/OrdersToolbar";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import React, { lazy, useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Search, RefreshCw, ChevronLeft, ChevronRight, ChevronDown, X, ShieldAlert, FileText, Shield, ExternalLink, Database, ShoppingBag, BarChart2 } from "lucide-react";
import { LazyPane } from "../lib/lazyPane";

import VendorTrackerPage from "./VendorTrackerPage";
const ListingQueueTab = lazy(() => import("../components/viktor/listing-queue/ListingQueueTab"));
const VendorCoverageTab = lazy(() => import("../components/viktor/vendor-coverage/VendorCoverageTab"));
const IncomingBatchTab = lazy(() => import("../components/listing/IncomingBatchTab"));
const GoogleListingHealthTab = lazy(() => import("../components/products/GoogleListingHealthTab"));
const InventoryUpdateTab = lazy(() => import("../components/InventoryUpdateTab"));
const MissingItemsTab = lazy(() => import("../components/MissingItemsTab"));
const WarehousePage = lazy(() => import("./WarehousePage"));
const ListingPage = lazy(() => import("./ListingPage"));
import { AddColumnHeader, DeletableColumnHeader } from "../components/InlineSheetColumnControls";
import { loadUserColumns, saveUserColumns } from "../lib/columnPrefs";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { api } from "../lib/api";
import { useGetVendorListQuery } from "../store/merchandisingApi";
import { useGetShippingSummaryQuery } from "../store/warehouseApi";
import { TableSkeleton } from "../components/ui/Skeleton";
import { useLocation } from "react-router-dom";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";

const MERCHANT_ISSUES_TIMEOUT_MS = 60 * 1000;
const PRODUCT_ERRORS_CACHE_PREFIX = "productErrors.dashboard.v3";
const PRODUCT_ERRORS_SHEET_ID = "1ukT3NvNI8PXNUiv3yeqIj4eyl9GP4I477AHtchT_5mM";
const PRODUCT_ERRORS_SHEET_URL = `https://docs.google.com/spreadsheets/d/${PRODUCT_ERRORS_SHEET_ID}/edit`;
const COMPETITOR_TRACKER_ID = "1E8UvDfdatUEZ6tWF1EMEkDlDVNQksbZdwWlCE1NURPA";
const COMPETITOR_TRACKER_URL = `https://docs.google.com/spreadsheets/d/${COMPETITOR_TRACKER_ID}/edit`;
const VERIFIED_SOURCES_ID = "1gfv2wC_cNHIuLCA0lQrtx1COhh6hiIYoGg_tcGA3L4A";
const VERIFIED_SOURCES_URL = `https://docs.google.com/spreadsheets/d/${VERIFIED_SOURCES_ID}/edit`;
const AUDIT_INVENTORY_SHEET_ID = "1_hoYOOAcoSUzdUkju2FGtJQdF_2pudisg0fm3fPqTQ8";
const AUDIT_INVENTORY_SHEET_GID = "0";
const AUDIT_INVENTORY_SHEET_URL = `https://docs.google.com/spreadsheets/d/${AUDIT_INVENTORY_SHEET_ID}/edit?gid=${AUDIT_INVENTORY_SHEET_GID}#gid=${AUDIT_INVENTORY_SHEET_GID}`;
const PRODUCT_PERFORMANCE_STORES = ["TDO", "WDO", "KOS", "IM"] as const;
const PRODUCT_PERFORMANCE_PAGE_SIZE = 100;

type ProductPerformanceStore = "ALL" | typeof PRODUCT_PERFORMANCE_STORES[number];
type SheetSort = { columnIndex: number; direction: "asc" | "desc" } | null;
type ErrorColumnKey = "product" | "vendor" | "country" | "size" | "issueCodes" | "description" | "detail" | "servability" | "destination" | "resolution" | "docs";

type SheetColumn = {
  name: string;
  col_index: number;
  letter?: string;
};

type SheetPayload = {
  spreadsheet_id: string;
  sheet_gid: number;
  sheet_title: string;
  headers: string[];
  columns?: SheetColumn[];
  rows: {
    sheet_row: number;
    values: string[];
    source?: string;
    source_store?: string;
    source_sheet_row?: number;
  }[];
};

const PRODUCT_ERROR_SHEET_KEYS: Record<Exclude<ProductPerformanceStore, "ALL">, string> = {
  TDO: "listing_product_error_tdo",
  WDO: "listing_product_error_wdo",
  KOS: "listing_product_error_kos",
  IM: "listing_product_error_im",
};

const ERROR_COLUMNS: { key: ErrorColumnKey; label: string }[] = [
  { key: "product", label: "Style" },
  { key: "vendor", label: "Vendor" },
  { key: "country", label: "Country" },
  { key: "size", label: "Size" },
  { key: "issueCodes", label: "Issue Code" },
  { key: "description", label: "Description" },
  { key: "detail", label: "Detail" },
  { key: "servability", label: "Serv" },
  { key: "destination", label: "Dest" },
  { key: "resolution", label: "Resolution" },
  { key: "docs", label: "Docs" },
];

const DEFAULT_ERROR_COLUMNS = ERROR_COLUMNS.reduce((acc, col) => {
  acc[col.key] = true;
  return acc;
}, {} as Record<ErrorColumnKey, boolean>);


async function loadProductErrorsSheetJsonp(store: ProductPerformanceStore, force = false): Promise<SheetPayload> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 60000);
  let res: Response;
  try {
    res = await fetch(`/api/seo/product-performance-sheet?store=${encodeURIComponent(store)}${force ? "&force=1" : ""}`, {
      headers: { Authorization: `Bearer ${localStorage.getItem("tdo_token")}` },
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw new Error(`${store} sheet load timed out.`);
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
  }
  if (!res.ok) {
    throw new Error(`Sheet request failed with ${res.status}`);
  }
  const data = await res.json();
  if (data?.error) {
    throw new Error(data.error);
  }
  return {
    spreadsheet_id: data.spreadsheet_id || PRODUCT_ERRORS_SHEET_ID,
    sheet_gid: store === "ALL" ? -1 : PRODUCT_PERFORMANCE_STORES.indexOf(store as any),
    sheet_title: data.sheet_title || store,
    headers: data.headers || [],
    columns: data.columns || (data.headers || []).map((header: string, index: number) => ({
      name: header,
      col_index: index,
    })),
    rows: data.rows || [],
  };
}


function fetchAuditInventorySheetData(): Promise<SheetPayload> {
  return api.templateSheet.forSheet("listing_audit_inventory").get().then(data => ({
    spreadsheet_id: data.spreadsheet_id,
    sheet_gid: Number(AUDIT_INVENTORY_SHEET_GID),
    sheet_title: data.sheet_name || "Audit Inventory",
    headers: data.headers,
    columns: data.columns,
    rows: data.rows,
  }));
}
function isUrl(value: string) {
  return /^https?:\/\//i.test(value.trim());
}

function formatCellDate(value: string, header: string) {
  if (!value || value === "-") return value;
  const lowerHeader = header.trim().toLowerCase();
  if (lowerHeader === "date created" || lowerHeader === "last updated") {
    const parts = value.split(" ");
    const datePart = parts[0];
    const dateTokens = datePart.split("-");
    
    if (dateTokens.length === 3) {
      const [y, m, d] = dateTokens;
      const monthIndex = parseInt(m, 10) - 1;
      const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
      
      if (monthIndex >= 0 && monthIndex < 12) {
        const monthStr = months[monthIndex];
        const yearStr = y.slice(-2);
        const formatted = `${monthStr}-${d}-${yearStr}`;
        if (parts.length > 1) {
          return `${formatted} ${parts.slice(1).join(" ")}`;
        }
        return formatted;
      }
    }
    
    // Fallback if not YYYY-MM-DD
    const dateObj = new Date(datePart);
    if (!isNaN(dateObj.getTime())) {
      const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
      const mStr = months[dateObj.getUTCMonth()];
      const dStr = String(dateObj.getUTCDate()).padStart(2, '0');
      const yStr = String(dateObj.getUTCFullYear()).slice(2);
      const formatted = `${mStr}-${dStr}-${yStr}`;
      if (parts.length > 1) {
        return `${formatted} ${parts.slice(1).join(" ")}`;
      }
      return formatted;
    }
  }
  return value;
}

function formatDateTime(value: string) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function ProductIssueImage({ urls, className, iconSize = 14 }: { urls: string[]; className: string; iconSize?: number }) {
  const [index, setIndex] = useState(0);
  const src = urls[index];

  if (!src) {
    return (
      <div className="h-full w-full flex items-center justify-center text-dark-text3">
        <Search size={iconSize} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt=""
      className={className}
      loading="lazy"
      onError={() => setIndex(next => (next + 1 < urls.length ? next + 1 : urls.length))}
    />
  );
}

export default function ProductErrorsPage({ auth }: { auth: any }) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "product_errors");
  const canFeature = useCallback((name: string) => canUseDashboardFeature(
    dashboard, `can_feature_pe_${name}`, auth.user?.role, auth.sections?.product_errors, dashboards,
  ), [dashboard, dashboards, auth.user?.role, auth.sections?.product_errors]);
  const canViewErrorOverview = auth.canSubViewProductErrorsErrorOverview?.("product_errors") ?? false;
  const canViewProductError = auth.canSubViewProductErrorsProductError?.("product_errors") ?? false;
  const canViewOos = auth.canSubViewProductErrorsOos?.("product_errors") ?? false;
  const location = useLocation();
  const [enlargedImg, setEnlargedImg] = useState<string | null>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [perPage] = useState(30);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [uniqueCountries, setUniqueCountries] = useState<string[]>([]);
  const [search, setSearch] = useUserPreferenceState("productErrors.search", "");
  const [countryFilter, setCountryFilter] = useUserPreferenceState("productErrors.country", "US");

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const q = params.get("search") || params.get("style");
    const tabParam = params.get("tab");
    if (q) {
      if (tabParam === "performance") {
        setSheetSearch(q);
        setActiveSheetStore("ALL");
        setTab("performance");
      } else if (tabParam === "audit-inventory") {
        setAuditInventorySearch(q);
        setAuditInventoryPage(1);
        setTab("audit-inventory");
      } else {
        setSearch(q);
        setTab(tabParam === "dashboard" ? "dashboard" : "dashboard");
      }
      setPage(1);
    }
  }, [location.search]);
  const [approvalFilter, setApprovalFilter] = useUserPreferenceState("productErrors.approval", "");
  const [issueCodeFilter, setIssueCodeFilter] = useUserPreferenceState("productErrors.issueCode", "");
  const [vendorFilter, setVendorFilter] = useUserPreferenceState("productErrors.vendor", "");
  const [images, setImages] = useState<Record<string, string[]>>({});
  const [lightbox, setLightbox] = useState<{ productId: string; urls: string[]; index: number } | null>(null);
  const [textPopup, setTextPopup] = useState<{ title: string; content: string } | null>(null);
  const [dashboardOptions, setDashboardOptions] = useState<{ vendors: { name: string; count: number }[]; approvals: { name: string; count: number }[]; issueCodes: { name: string; count: number }[] }>({ vendors: [], approvals: [], issueCodes: [] });
  const [requestedTab, setTab] = useState<"dashboard" | "performance" | "vendor_tracker" | "incoming" | "missing" | "inventory-update" | "audit-inventory" | "listing" | "listing_queue" | "vendor_coverage" | "oos-items" | "connection_sheet" | "connections" | "listing_health">(() => new URLSearchParams(window.location.search).get("tab") === "vendor_coverage" ? "vendor_coverage" : "vendor_tracker");
  const [csSubTab, setCsSubTab] = useState<"vendor_list" | "missing" | "audit_inventory" | "listing" | "oos" | "error_overview" | "product_error">("vendor_list");
  const [csOosSubTab, setCsOosSubTab] = useState<"oos_summary" | "oos_details">("oos_summary");

  const tabs = useMemo(() => {
    const list: { key: "dashboard" | "performance" | "vendor_tracker" | "incoming" | "missing" | "inventory-update" | "audit-inventory" | "listing" | "listing_queue" | "vendor_coverage" | "oos-items" | "connection_sheet" | "connections" | "listing_health"; label: string }[] = [
      { key: "vendor_tracker", label: "Overview" },
      { key: "incoming", label: "Incoming" },
      { key: "missing", label: "Missing" },
      { key: "listing_queue", label: "Listing Queue" },
      { key: "vendor_coverage", label: "Vendor Coverage" },
    ];
    if (auth.canSubViewProductErrorsListing?.("product_errors") ?? true) {
      list.push({ key: "listing", label: "Listing" });
      list.push({ key: "listing_health", label: "Google Listing Health" });
    }
    // OOS opens through Inventory and reuses the same WarehousePage workspace.
    // if (auth.canSubViewProductErrorsErrorOverview?.("product_errors") ?? true) list.push({ key: "dashboard", label: "Error Overview" });
    // if (auth.canSubViewProductErrorsProductError?.("product_errors") ?? true) list.push({ key: "performance", label: "Product Error" });
    list.push({ key: "connection_sheet", label: "Connection Sheet" }, { key: "connections", label: "Connections" });
    return list.filter(item => {
      const key = item.key === "oos-items" ? "oos_items" : item.key;
      return isDashboardTabOn(dashboards, "product_errors", key) &&
        (item.key === "listing" || item.key === "oos-items" || canFeature(key));
    });
  }, [auth, dashboards, canFeature]);
  const tab = tabs.some(item => item.key === requestedTab) ? requestedTab : tabs[0]?.key;
  const inPanel = useWorkspaceSubtabs(tabs, tab, key => setTab(key as never));

  useEffect(() => {
    if (tab && tab !== requestedTab) setTab(tab);
    setLightbox(null);
    setTextPopup(null);
    setEnlargedImg(null);
  }, [tab, requestedTab, canFeature]);

  useEffect(() => {
    const hidden: Record<string, boolean> = {
      audit_inventory: !(auth.canSubViewProductErrorsAuditInventory?.("product_errors") ?? true),
      listing: !(auth.canSubViewProductErrorsListing?.("product_errors") ?? true),
      oos: !(auth.canSubViewProductErrorsOos?.("product_errors") ?? true),
      error_overview: !(auth.canSubViewProductErrorsErrorOverview?.("product_errors") ?? true),
      product_error: !(auth.canSubViewProductErrorsProductError?.("product_errors") ?? true),
    };
    if (hidden[csSubTab]) {
      setCsSubTab("vendor_list");
    }
  }, [csSubTab, auth]);
  const [dashboardFetchedAt, setDashboardFetchedAt] = useState<string>("");
  const [sheetFetchedAt, setSheetFetchedAt] = useState<string>("");
  const [vendorListFetchedAt, setVendorListFetchedAt] = useState<string>("");
  const [oosListFetchedAt, setOosListFetchedAt] = useState<string>("");
  /* The Missing tab renders from the local mirror, so the only timestamp worth
     surfacing on the Connection Sheet is when that mirror last read the sheet. */
  const [missingSyncedAt, setMissingSyncedAt] = useState<string>("");
  useEffect(() => {
    if (!canFeature("missing") && !canFeature("connection_sheet")) return;
    api.missingItems.stats()
      .then((r: any) => setMissingSyncedAt(r?.last_synced_at || ""))
      .catch(() => { /* the tab surfaces its own errors */ });
  }, [canFeature]);

  const { data: vendorListData } = useGetVendorListQuery(undefined, { skip: !canFeature("connection_sheet") });
  const { data: oosSummaryData } = useGetShippingSummaryQuery(undefined, { skip: !canViewOos || !canFeature("connection_sheet") });

  const dashboardRequestSeq = useRef(0);
  const [sheetData, setSheetData] = useState<SheetPayload | null>(null);
  const [sheetLoading, setSheetLoading] = useState(true);
  const [sheetError, setSheetError] = useState("");
  const [sheetSearch, setSheetSearch] = useUserPreferenceState("productErrors.sheet.search", "");
  const [tdoVendorFilter, setTdoVendorFilter] = useUserPreferenceState("productErrors.sheet.vendor", "");
  const [sheetIssueCodeFilter, setSheetIssueCodeFilter] = useUserPreferenceState("productErrors.sheet.issueCode", "");
  const [activeSheetStore, setActiveSheetStore] = useUserPreferenceState<ProductPerformanceStore>("productErrors.sheet.store", "ALL");
  const [sheetSort, setSheetSort] = useUserPreferenceState<SheetSort>("productErrors.sheet.sort", null);
  const [sheetPage, setSheetPage] = useState(1);
  const [auditInventoryData, setAuditInventoryData] = useState<SheetPayload | null>(null);
  const [auditInventoryLoading, setAuditInventoryLoading] = useState(false);
  const [auditInventoryError, setAuditInventoryError] = useState("");
  const [auditInventorySearch, setAuditInventorySearch] = useUserPreferenceState("productErrors.auditInventory.search", "");
  const [auditInventoryActionFilter, setAuditInventoryActionFilter] = useUserPreferenceState("productErrors.auditInventory.action", "");
  const [auditInventoryPage, setAuditInventoryPage] = useState(1);
  const [auditInventorySort, setAuditInventorySort] = useState<{ key: "quantity" | "date"; direction: "asc" | "desc" } | null>(null);
  const [auditInventoryFetchedAt, setAuditInventoryFetchedAt] = useState<string>("");
  const [productDeletingColumnIndex, setProductDeletingColumnIndex] = useState<number | null>(null);
  const [productColumnError, setProductColumnError] = useState("");
  const [productSavingCell, setProductSavingCell] = useState<string | null>(null);
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<Record<ErrorColumnKey, boolean>>(() => ({
    ...DEFAULT_ERROR_COLUMNS,
    ...loadUserColumns<Partial<Record<ErrorColumnKey, boolean>>>("productErrors.visibleColumns", {}),
  }));

  useEffect(() => {
    saveUserColumns("productErrors.visibleColumns", visibleColumns);
  }, [visibleColumns]);

  const [tdoColumnMenuOpen, setTdoColumnMenuOpen] = useState(false);
  const [tdoHiddenColumns, setTdoHiddenColumns] = useState<Record<string, boolean>>(() =>
    loadUserColumns<Record<string, boolean>>("productErrors.tdoHiddenColumns", {})
  );

  useEffect(() => {
    saveUserColumns("productErrors.tdoHiddenColumns", tdoHiddenColumns);
  }, [tdoHiddenColumns]);

  useEffect(() => {
    if (vendorListData) {
      setVendorListFetchedAt(new Date().toISOString());
    }
  }, [vendorListData]);

  useEffect(() => {
    if (oosSummaryData) {
      setOosListFetchedAt(new Date().toISOString());
    }
  }, [oosSummaryData]);

  async function loadAuditInventorySheet() {
    setAuditInventoryLoading(true);
    setAuditInventoryError("");
    try {
      const payload = await fetchAuditInventorySheetData();
      setAuditInventoryData(payload);
      setAuditInventoryFetchedAt(new Date().toISOString());
    } catch (e: any) {
      setAuditInventoryError(e?.message || "Audit inventory sheet failed to load.");
    } finally {
      setAuditInventoryLoading(false);
    }
  }

  useEffect(() => {
    if (tab === "audit-inventory" && !auditInventoryData && !auditInventoryLoading) {
      loadAuditInventorySheet();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const columnMenuRef = useRef<HTMLDivElement>(null);
  const tdoColumnMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (columnMenuRef.current && !columnMenuRef.current.contains(event.target as Node)) {
        setColumnMenuOpen(false);
      }
      if (tdoColumnMenuRef.current && !tdoColumnMenuRef.current.contains(event.target as Node)) {
        setTdoColumnMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const toggleTdoColumn = (header: string) => {
    setTdoHiddenColumns(prev => ({ ...prev, [header]: !prev[header] }));
  };
  const resetTdoColumns = () => setTdoHiddenColumns({});

  const productErrorSheetKeys =
    activeSheetStore === "ALL"
      ? Object.values(PRODUCT_ERROR_SHEET_KEYS)
      : [PRODUCT_ERROR_SHEET_KEYS[activeSheetStore as Exclude<ProductPerformanceStore, "ALL">]];
  const canEditListingSheets = Boolean(auth?.canEdit?.("product_errors"));
  const canEditProductErrorSheet = canEditListingSheets && auth.canSubEditPrices("product_errors") && productErrorSheetKeys.every(Boolean);

  const addProductColumn = async (name: string) => {
    if (!canEditProductErrorSheet) return;
    setProductColumnError("");
    for (const sheetKey of productErrorSheetKeys) {
      await api.templateSheet.forSheet(sheetKey).addColumn({ name });
    }
    await fetchSheetData(activeSheetStore, true);
  };

  const deleteProductColumn = async (column: SheetColumn) => {
    if (!canEditProductErrorSheet || productDeletingColumnIndex !== null || column.col_index < 0) return;
    const label = column.name || column.letter || `Column ${column.col_index + 1}`;
    const target = activeSheetStore === "ALL" ? "all Product Error sheets" : `${activeSheetStore} Product Error sheet`;
    if (!window.confirm(`Delete column "${label}" from ${target}?`)) return;

    setProductDeletingColumnIndex(column.col_index);
    setProductColumnError("");
    try {
      for (const sheetKey of productErrorSheetKeys) {
        await api.templateSheet.forSheet(sheetKey).deleteColumn(column.col_index);
      }
      await fetchSheetData(activeSheetStore, true);
    } catch (err: any) {
      setProductColumnError(err?.message || "Failed to delete column.");
    } finally {
      setProductDeletingColumnIndex(null);
    }
  };

  const productSheetKeyForRow = (row: any) => {
    if (activeSheetStore === "ALL") {
      const sourceStore = String(row.source_store || "").toUpperCase() as Exclude<ProductPerformanceStore, "ALL">;
      return PRODUCT_ERROR_SHEET_KEYS[sourceStore] || "";
    }
    return PRODUCT_ERROR_SHEET_KEYS[activeSheetStore as Exclude<ProductPerformanceStore, "ALL">] || "";
  };

  const productSheetRowForRow = (row: any) => {
    return Number(activeSheetStore === "ALL" ? row.source_sheet_row : row.sheet_row);
  };

  const saveProductCell = async (sheetKey: string, sheetRow: number, colIndex: number, value: string) => {
    const key = `${sheetKey}:${sheetRow}:${colIndex}`;
    if (!sheetKey || productSavingCell === key) return;

    setProductSavingCell(key);
    setProductColumnError("");
    try {
      await api.templateSheet.forSheet(sheetKey).updateCell({ sheet_row: sheetRow, col_index: colIndex, value });
      await fetchSheetData(activeSheetStore, true);
    } catch (err: any) {
      setProductColumnError(err?.message || "Failed to save cell.");
    } finally {
      setProductSavingCell(null);
    }
  };

  const isColumnVisible = (key: ErrorColumnKey) => visibleColumns[key] !== false;
  const toggleColumn = (key: ErrorColumnKey) => {
    setVisibleColumns(prev => {
      const currentlyVisible = prev[key] !== false;
      if (currentlyVisible && ERROR_COLUMNS.filter(col => prev[col.key] !== false).length <= 1) {
        return prev;
      }
      return { ...prev, [key]: !currentlyVisible };
    });
  };
  const resetColumns = () => setVisibleColumns(DEFAULT_ERROR_COLUMNS);

  const rowMatchesFilters = (row: any) => {
    const rowCountry = extractCountry(row["Product ID"]);
    if (countryFilter && rowCountry !== countryFilter.toUpperCase()) return false;
    if (vendorFilter) {
      const vendor = String(row["Vendor"] || row["vendor"] || row["Vendor Name"] || "");
      if (vendor !== vendorFilter) return false;
    }
    if (approvalFilter) {
      const status = String(row["Servability"] || "").toLowerCase();
      if (status !== approvalFilter.toLowerCase()) return false;
    }
    if (search) {
      const s = search.toLowerCase();
      const haystack = [
        row["Product ID"],
        row["Title"],
        row["Issue Code"],
        row["Style"],
        row["Description"],
        row["Detail"],
        row["Destination"],
        row["Resolution"],
        row["Vendor"],
        row["Store"],
        rowCountry,
      ].join(" ").toLowerCase();
      if (!haystack.includes(s)) return false;
    }
    return true;
  };

  const fetchImagesForRows = async (sourceRows: any[]) => {
    const representativeIds: string[] = [];
    const seenBaseIds = new Set<string>();
    const links: Record<string, string> = {};

    for (const r of sourceRows) {
      const pid = r["Product ID"];
      if (!pid) continue;
      const baseId = getBaseProductId(pid);
      if (!seenBaseIds.has(baseId)) {
        seenBaseIds.add(baseId);
        representativeIds.push(pid);
      }
      if (!links[pid]) {
        links[pid] = r["Link"];
      }
    }

    if (representativeIds.length === 0) return;
    console.log("[fetchImagesForRows] Requesting images for", representativeIds.length, "product IDs:", representativeIds);
    try {
      const imgRes = await fetch("/api/seo/merchant-issues/product-images", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("tdo_token")}` },
        body: JSON.stringify({ product_ids: representativeIds, links }),
      });
      console.log("[fetchImagesForRows] Response status:", imgRes.status);
      if (!imgRes.ok) {
        console.error(`[fetchImagesForRows] Images fetch failed with status ${imgRes.status}`);
        return;
      }
      const imgData = await imgRes.json();
      console.log("[fetchImagesForRows] Resolved images:", imgData.images);
      setImages(prev => ({ ...prev, ...(imgData.images || {}) }));
    } catch (err) {
      console.error("[fetchImagesForRows] Error fetching images:", err);
    }
  };

  const fetchData = async () => {
    const requestSeq = ++dashboardRequestSeq.current;
    if (!canViewErrorOverview) {
      setRows([]); setTotal(0); setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError("");
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), MERCHANT_ISSUES_TIMEOUT_MS);
    const dashboardCacheKey = `${PRODUCT_ERRORS_CACHE_PREFIX}:user:${auth.user?.id ?? "unknown"}:${page}:${perPage}:${search.trim() || "all"}:${countryFilter || "all-countries"}:${issueCodeFilter || "all-issue-codes"}:${approvalFilter || "all-approval"}:${vendorFilter || "all-vendors"}`;
    let accessDenied = false;
    try {
      const params = new URLSearchParams({ page: String(page), per_page: String(perPage) });
      if (search) params.set("search", search);
      if (countryFilter) params.set("country", countryFilter);
      if (issueCodeFilter) params.set("issue_code", issueCodeFilter);
      if (approvalFilter) params.set("servability", approvalFilter);
      if (vendorFilter) params.set("vendor", vendorFilter);
      const res = await fetch(`/api/seo/merchant-issues?${params}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("tdo_token")}` },
        signal: controller.signal,
      });
      if (!res.ok) {
        accessDenied = res.status === 401 || res.status === 403;
        throw new Error(`Merchant issues request failed with ${res.status}`);
      }
      const d = await res.json();
      if (requestSeq !== dashboardRequestSeq.current) return;
      const fetchedRows = d.rows || [];
      setRows(fetchedRows);
      setTotal(d.total || 0);
      setUniqueCountries(d.countries || []);
      setDashboardOptions({ vendors: d.vendors || [], approvals: d.approvals || [], issueCodes: d.issue_codes || [] });
      setDashboardFetchedAt(new Date().toISOString());
      try {
        localStorage.setItem(dashboardCacheKey, JSON.stringify({
          cachedAt: Date.now(),
          rows: fetchedRows,
          total: d.total || 0,
          countries: d.countries || [],
          vendors: d.vendors || [],
          approvals: d.approvals || [],
          issueCodes: d.issue_codes || [],
        }));
      } catch {
        // Ignore storage failures; live data is already in state.
      }
      console.log("[fetchData] Network rows loaded successfully:", fetchedRows.length);
      fetchImagesForRows(fetchedRows).catch(console.error);
    } catch (e) {
      if (requestSeq !== dashboardRequestSeq.current) return;
      console.error("[fetchData] Network request failed:", e);
      setLoadError("Product errors could not be loaded. Please retry.");
      if (accessDenied) {
        setRows([]); setTotal(0);
        return;
      }
      try {
        console.log("[fetchData] Attempting to load from localStorage cache:", dashboardCacheKey);
        const cached = localStorage.getItem(dashboardCacheKey);
        if (cached) {
          const parsed = JSON.parse(cached);
            if (Array.isArray(parsed.rows)) {
            console.log("[fetchData] Cache hits - rows count:", parsed.rows.length);
            setRows(parsed.rows);
            setTotal(Number(parsed.total) || parsed.rows.length || 0);
            setUniqueCountries(Array.isArray(parsed.countries) ? parsed.countries : []);
            setDashboardOptions({
              vendors: Array.isArray(parsed.vendors) ? parsed.vendors : [],
              approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
              issueCodes: Array.isArray(parsed.issueCodes) ? parsed.issueCodes : [],
            });
            if (parsed.cachedAt) setDashboardFetchedAt(new Date(parsed.cachedAt).toISOString());
            setLoadError("");
            fetchImagesForRows(parsed.rows).catch(console.error);
          }
        } else {
          console.log("[fetchData] No cache entry found for key:", dashboardCacheKey);
        }
      } catch (cacheErr) {
        console.error("[fetchData] Cache fallback failed:", cacheErr);
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (requestSeq === dashboardRequestSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (tab === "dashboard") {
      fetchData();
    }
  }, [tab, page, search, countryFilter, issueCodeFilter, approvalFilter, vendorFilter, canViewErrorOverview]);


  const fetchSheetData = async (store: ProductPerformanceStore = activeSheetStore, force = false) => {
    if (!canViewProductError) {
      setSheetData(null); setSheetLoading(false);
      return;
    }
    setSheetLoading(true);
    setSheetError("");
    try {
      const data = await loadProductErrorsSheetJsonp(store, force);
      
      const headers = [...(data.headers || [])];
      const columns = data.columns?.length
        ? [...data.columns]
        : headers.map((header, index) => ({ name: header, col_index: index }));
      const findIdx = (str: string) => headers.findIndex(h => h.toLowerCase().includes(str.toLowerCase()));
      
      let anomaliesIdx = findIdx("anomalies");
      let dateCreatedIdx = findIdx("date created");
      if (anomaliesIdx !== -1 && dateCreatedIdx !== -1) {
        const anomaliesCol = headers.splice(anomaliesIdx, 1)[0];
        const anomaliesColumn = columns.splice(anomaliesIdx, 1)[0];
        dateCreatedIdx = findIdx("date created");
        headers.splice(dateCreatedIdx + 1, 0, anomaliesCol);
        columns.splice(dateCreatedIdx + 1, 0, anomaliesColumn);
      }
      
      let pageViewsIdx = headers.findIndex(h => h.toLowerCase().includes("page views") && !h.toLowerCase().includes("vs"));
      let totalUnitsIdx = findIdx("total units sold");
      if (pageViewsIdx !== -1 && totalUnitsIdx !== -1 && totalUnitsIdx >= pageViewsIdx) {
        const colsToMove = headers.splice(pageViewsIdx, totalUnitsIdx - pageViewsIdx + 1);
        const columnsToMove = columns.splice(pageViewsIdx, totalUnitsIdx - pageViewsIdx + 1);
        let lastUpdatedIdx = findIdx("last updated");
        if (lastUpdatedIdx !== -1) {
          headers.splice(lastUpdatedIdx + 1, 0, ...colsToMove);
          columns.splice(lastUpdatedIdx + 1, 0, ...columnsToMove);
        } else {
          headers.push(...colsToMove);
          columns.push(...columnsToMove);
        }
      }
      
      const issueCodeIdx = findIdx("issue code");
      dateCreatedIdx = findIdx("date created");
      if (issueCodeIdx !== -1 && dateCreatedIdx !== -1 && issueCodeIdx !== dateCreatedIdx + 1) {
        const issueCol = headers.splice(issueCodeIdx, 1)[0];
        const issueColumn = columns.splice(issueCodeIdx, 1)[0];
        dateCreatedIdx = findIdx("date created");
        headers.splice(dateCreatedIdx + 1, 0, issueCol);
        columns.splice(dateCreatedIdx + 1, 0, issueColumn);
      }

      const newOrderIndices = headers.map(h => data.headers.indexOf(h));
      const newRows = (data.rows || []).map(row => ({
        ...row,
        values: newOrderIndices.map(idx => row.values[idx] || "")
      }));
      
      setSheetPage(1);
      setSheetData({ ...data, headers, columns, rows: newRows });
      setSheetFetchedAt(new Date().toISOString());
    } catch (err: any) {
      console.error(err);
      setSheetError(err?.message || `${store} sheet load nahi ho payi.`);
      setSheetData(null);
    } finally {
      setSheetLoading(false);
    }
  };

  useEffect(() => {
    if (tab === "performance" || (tab === "connection_sheet" && csSubTab === "product_error")) {
      void fetchSheetData(activeSheetStore);
    }
  }, [tab, csSubTab, activeSheetStore, canViewProductError]);

  useEffect(() => {
    setProductColumnError("");
    setProductDeletingColumnIndex(null);
    setProductSavingCell(null);
  }, [activeSheetStore]);

  // Extract country code from product ID
  const extractCountry = (productId: string | undefined): string => {
    if (!productId) return "--";
    const parts = productId.split(":");
    return parts.length >= 3 && parts[2] ? parts[2].toUpperCase() : "--";
  };

  // Extract base product ID (Shopify Product ID) to group across countries and sizes
  const getBaseProductId = (productId: string | undefined): string => {
    if (!productId) return "";
    const value = String(productId);
    const underscoreParts = value.split("_");
    if (underscoreParts.length >= 3) return underscoreParts[underscoreParts.length - 2];
    if (underscoreParts.length >= 2) {
      const left = underscoreParts[0];
      const colonParts = left.split(":");
      const maybeId = colonParts[colonParts.length - 1];
      if (/^\d+$/.test(maybeId)) return maybeId;
    }
    const numericMatch = value.match(/(?:^|:)(\d{8,})(?:_|$)/);
    return numericMatch ? numericMatch[1] : value;
  };

  const getAdminLink = (productId: string | undefined): string => {
    const baseId = getBaseProductId(productId);
    return baseId ? `https://admin.shopify.com/store/thedressoutlet/products/${baseId}` : "";
  };

  // Clean title by removing size options and " - The Dress Outlet" branding
  const cleanTitle = (title: string): string => {
    if (!title) return "";
    let clean = title.replace(/\s*-\s*The\s*Dress\s*Outlet/gi, "");
    const parts = clean.split("/");
    return parts.length > 1 ? parts.slice(0, -1).join("/").trim() : clean;
  };

  const extractStyle = (title: string | undefined, productId?: string, link?: string, hydratedStyle?: string): string => {
    const directStyle = String(hydratedStyle || "").trim();
    const rawTitle = String(title || "");
    const rawLink = String(link || "");
    const titleUpper = rawTitle.toUpperCase();
    const linkUpper = rawLink.toUpperCase();
    const skip = new Set([
      "HTML", "HTTPS", "SHOPIFY", "PRODUCTS", "VARIANT", "CURRENCY", "COUNTRY", "THE", "DRESS", "OUTLET",
      "ADRIANNA", "PAPELL", "ALEXANDER", "DAYMOR", "MAY", "QUEEN", "CONNECTED", "APPAREL",
    ]);

    const validStyle = (value: string) => {
      const clean = value.replace(/[^A-Z0-9]/g, "").toUpperCase();
      if (!clean || skip.has(clean)) return "";
      if (/^\d+$/.test(clean)) return clean.length <= 6 ? clean : "";
      if (!/[A-Z]/.test(clean) || !/\d/.test(clean)) return "";
      if (clean.length < 2 || clean.length > 18) return "";
      return clean;
    };

    const specificPatterns = [
      /TRF\d{3,}[A-Z0-9]*/g,
      /AP\d[A-Z]\d{3,}[A-Z0-9]*/g,
      /AD\d[A-Z]\d{3,}[A-Z0-9]*/g,
      /MQ\d{3,}[A-Z0-9]*/g,
      /LK\d{3,}[A-Z0-9]*/g,
      /RQ\d{3,}[A-Z0-9]*/g,
      /\d{3,}[A-Z]\d{2,}[A-Z0-9]*/g,
    ];
    for (const source of [titleUpper, linkUpper]) {
      for (const pattern of specificPatterns) {
        const matches = source.match(pattern) || [];
        for (const match of matches) {
          const style = validStyle(match);
          if (style) return style;
        }
      }
    }

    const genericMatches = titleUpper.match(/\b(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{4,}\b/g) || [];
    for (const match of genericMatches) {
      const style = validStyle(match);
      if (style) return style;
    }

    const directValid = validStyle(directStyle);
    if (directValid) return directValid;

    const variantPart = String(productId || "").split("_").pop() || "";
    const styleFromProductId = validStyle(variantPart.split("-")[0] || "");
    return styleFromProductId;
  };

  const extractSizeFromProductId = (productId: string | undefined): string => {
    if (!productId) return "";
    const variantPart = String(productId).split("_").pop() || "";
    if (!variantPart || variantPart === productId) return "";
    const pieces = variantPart.split("-").map(x => x.trim()).filter(Boolean);
    if (pieces.length < 2) return "";
    return pieces[pieces.length - 1].toUpperCase();
  };

  // Extract size/option suffix from variant title or Merchant product ID SKU suffix
  const extractSize = (title: string, productId?: string): string => {
    if (title) {
      const parts = title.split("/");
      if (parts.length > 1) {
        const last = parts[parts.length - 1].trim();
        const cleaned = last.replace(/\s*-\s*The\s*Dress\s*Outlet/gi, "").trim();
        if (cleaned) return cleaned;
      }
    }
    return extractSizeFromProductId(productId);
  };

  const baseGroups = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const r of rows) {
      const productId = r["Product ID"] || r["Link"];
      const baseId = getBaseProductId(productId);
      if (!map.has(baseId)) map.set(baseId, []);
      map.get(baseId)!.push(r);
    }
    return Array.from(map.values());
  }, [rows]);

  const dashboardFilterOptions = useMemo(() => {
    const vendorCounts = new Map<string, number>();
    const approvalCounts = new Map<string, number>();
    for (const group of baseGroups) {
      const firstMatchingCountry = group.find(row => !countryFilter || extractCountry(row["Product ID"]) === countryFilter.toUpperCase());
      if (!firstMatchingCountry) continue;
      const groupRows = group.filter(row => !countryFilter || extractCountry(row["Product ID"]) === countryFilter.toUpperCase());
      const vendor = deduped(groupRows.map(row => row["Vendor"] || row["vendor"] || row["Vendor Name"])).filter(Boolean).join(", ");
      if (vendor) vendorCounts.set(vendor, (vendorCounts.get(vendor) || 0) + 1);
      for (const status of visibleServabilityBadges(groupRows.map(row => row["Servability"]))) {
        const label = String(status || "").trim();
        if (label) approvalCounts.set(label, (approvalCounts.get(label) || 0) + 1);
      }
    }
    return {
      vendors: Array.from(vendorCounts.entries()).sort((a, b) => a[0].localeCompare(b[0])),
      approvals: Array.from(approvalCounts.entries()).sort((a, b) => a[0].localeCompare(b[0])),
    };
  }, [baseGroups, countryFilter]);

  // Group rows by base variant ID so products across all countries collapse into one row
  const groups = useMemo(() => {
    return baseGroups
      .map(group => group.filter(rowMatchesFilters))
      .filter(group => group.length > 0);
  }, [baseGroups, search, countryFilter, vendorFilter, approvalFilter]);

  // Deduplicate values globally across the group
  function deduped<T>(arr: T[]): T[] {
    return Array.from(new Set(arr.filter(Boolean)));
  }

  function visibleServabilityBadges(values: string[]): string[] {
    const unique = deduped(values);
    const hasActionable = unique.some(v => ["disapproved", "demoted"].includes(String(v).toLowerCase()));
    return hasActionable
      ? unique.filter(v => String(v).toLowerCase() !== "unaffected")
      : unique;
  }


  const mergedIssueRows = useMemo(() => {
    type MergedIssueRow = {
      productGroup: any[];
      row: any;
      destinations: string[];
      docs: string[];
      issueCount: number;
      key: string;
    };

    const merged: MergedIssueRow[] = [];
    for (const group of groups) {
      const byIssue = new Map<string, MergedIssueRow>();
      for (const row of group) {
        const country = extractCountry(row["Product ID"]);
        const size = extractSize(row["Title"], row["Product ID"]);
        const docs = String(row["Documentation"] || "").trim();
        const signature = [
          getBaseProductId(row["Product ID"] || row["Link"]),
          country,
          size,
          String(row["Issue Code"] || "").trim(),
          String(row["Description"] || "").trim(),
          String(row["Detail"] || "").trim(),
          String(row["Servability"] || "").trim(),
          String(row["Resolution"] || "").trim(),
        ].join("||");

        const existing = byIssue.get(signature);
        if (existing) {
          const destination = String(row["Destination"] || "").trim();
          if (destination && !existing.destinations.includes(destination)) existing.destinations.push(destination);
          if (docs && !existing.docs.includes(docs)) existing.docs.push(docs);
          existing.issueCount += 1;
        } else {
          const destination = String(row["Destination"] || "").trim();
          byIssue.set(signature, {
            productGroup: group,
            row,
            destinations: destination ? [destination] : [],
            docs: docs ? [docs] : [],
            issueCount: 1,
            key: signature,
          });
        }
      }
      merged.push(...byIssue.values());
    }
    return merged;
  }, [groups]);

  const totalPages = Math.ceil(total / perPage);
  const toggleSheetSort = (columnIndex: number) => {
    setSheetSort(current => current?.columnIndex === columnIndex
      ? { columnIndex, direction: current.direction === "desc" ? "asc" : "desc" }
      : { columnIndex, direction: "desc" }
    );
  };
  const sheetSortIcon = (columnIndex: number) => {
    if (sheetSort?.columnIndex !== columnIndex) return null;
    return <ChevronDown size={12} className={`text-emerald-300 transition-transform ${sheetSort.direction === "asc" ? "rotate-180" : ""}`} />;
  };
  const isSheetSortableColumn = (columnIndex: number) => {
    if (columnIndex < 0) return true;
    const header = sheetData?.headers[columnIndex]?.trim().toLowerCase() || "";
    if (["style number", "product url", "dress image", "admin link"].includes(header)) return false;
    const values = (sheetData?.rows || [])
      .map(row => String(row.values[columnIndex] || "").trim())
      .filter(value => value && value !== "-" && value.toLowerCase() !== "n/a")
      .slice(0, 25);
    if (!values.length) return false;
    return values.some(value => {
      if (/^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value))) return true;
      const numeric = Number(value.replace(/,/g, "").match(/-?\d+(\.\d+)?/)?.[0]);
      return !Number.isNaN(numeric) && /\d/.test(value);
    });
  };
  const parseSheetSortValue = (value: string) => {
    const raw = String(value || "").trim();
    if (!raw || raw === "-" || raw.toLowerCase() === "n/a") return { type: "empty", value: "" };
    const dateValue = Date.parse(raw);
    if (/^\d{4}-\d{2}-\d{2}/.test(raw) && !Number.isNaN(dateValue)) return { type: "number", value: dateValue };
    const numeric = Number(raw.replace(/,/g, "").match(/-?\d+(\.\d+)?/)?.[0]);
    if (!Number.isNaN(numeric) && /\d/.test(raw)) return { type: "number", value: numeric };
    return { type: "text", value: raw.toLowerCase() };
  };
  useEffect(() => {
    if (sheetSort && !isSheetSortableColumn(sheetSort.columnIndex)) {
      setSheetSort(null);
    }
  }, [sheetData?.rows, sheetSort]);

  const tdoUniqueVendors = useMemo(() => {
    if (!sheetData?.rows || !sheetData?.headers) return [];
    
    const headers = sheetData.headers.map(h => h.trim().toLowerCase());
    let vendorIdx = headers.indexOf("vendor");
    if (vendorIdx === -1) vendorIdx = headers.indexOf("vendor name");
    
    if (vendorIdx === -1) return [];
    
    const vendors = new Set<string>();
    for (const row of sheetData.rows) {
      const v = row.values[vendorIdx];
      if (v && v.trim() && v.trim() !== "-" && v.trim().toLowerCase() !== "n/a") {
        vendors.add(v.trim());
      }
    }
    return Array.from(vendors).sort();
  }, [sheetData]);

  const sheetIssueCodeOptions = useMemo(() => {
    if (!sheetData?.rows || !sheetData?.headers) return [];
    const headers = sheetData.headers.map(h => h.trim().toLowerCase());
    const issueIdx = headers.indexOf("issue code");
    if (issueIdx === -1) return [];
    const counts = new Map<string, number>();
    for (const row of sheetData.rows) {
      const raw = String(row.values[issueIdx] || "").trim();
      if (!raw || raw === "-" || raw.toLowerCase() === "n/a") continue;
      raw.split(",").map(code => code.trim()).filter(Boolean).forEach(code => {
        counts.set(code, (counts.get(code) || 0) + 1);
      });
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [sheetData]);

  const filteredSheetRows = useMemo(() => {
    const rows = sheetData?.rows || [];
    const headers = sheetData?.headers?.map(h => h.trim().toLowerCase()) || [];
    let filtered = rows;

    if (tdoVendorFilter) {
      let vendorIdx = headers.indexOf("vendor");
      if (vendorIdx === -1) vendorIdx = headers.indexOf("vendor name");
      if (vendorIdx !== -1) {
        filtered = filtered.filter(row => {
          const v = row.values[vendorIdx];
          return v && v.trim() === tdoVendorFilter;
        });
      }
    }

    if (sheetIssueCodeFilter) {
      const issueIdx = headers.indexOf("issue code");
      if (issueIdx !== -1) {
        filtered = filtered.filter(row =>
          String(row.values[issueIdx] || "")
            .split(",")
            .map(code => code.trim())
            .includes(sheetIssueCodeFilter)
        );
      }
    }

    const needle = sheetSearch.trim().toLowerCase();
    const searched = needle ? filtered.filter(row => row.values.some(value => value.toLowerCase().includes(needle))) : filtered;
    if (!sheetSort) return searched;
    const directionFactor = sheetSort.direction === "asc" ? 1 : -1;
    return [...searched].sort((a, b) => {
      const aValue = sheetSort.columnIndex < 0 ? String(a.sheet_row) : (a.values[sheetSort.columnIndex] || "");
      const bValue = sheetSort.columnIndex < 0 ? String(b.sheet_row) : (b.values[sheetSort.columnIndex] || "");
      const parsedA = parseSheetSortValue(aValue);
      const parsedB = parseSheetSortValue(bValue);
      if (parsedA.type === "empty" && parsedB.type !== "empty") return 1;
      if (parsedB.type === "empty" && parsedA.type !== "empty") return -1;
      if (parsedA.type === "number" && parsedB.type === "number") {
        return ((parsedA.value as number) - (parsedB.value as number)) * directionFactor;
      }
      return String(parsedA.value).localeCompare(String(parsedB.value), undefined, { numeric: true, sensitivity: "base" }) * directionFactor;
    });
  }, [sheetData?.rows, sheetData?.headers, sheetSearch, sheetSort, tdoVendorFilter, sheetIssueCodeFilter]);

  const auditInventoryActionIndex = useMemo(() => {
    const headers = auditInventoryData?.headers || [];
    const index = headers.findIndex(header => header.trim().toLowerCase() === "action");
    return index >= 0 ? index : Math.min(3, Math.max(headers.length - 1, 0));
  }, [auditInventoryData?.headers]);
  const auditInventoryHeaders = useMemo(
    () => (auditInventoryData?.headers || []).slice(0, auditInventoryActionIndex + 1),
    [auditInventoryData?.headers, auditInventoryActionIndex],
  );
  const auditInventoryActionOptions = useMemo(() => {
    const values = new Set<string>();
    (auditInventoryData?.rows || []).forEach(row => {
      const value = (row.values[auditInventoryActionIndex] || "").trim();
      if (value) values.add(value);
    });
    return Array.from(values).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }, [auditInventoryData?.rows, auditInventoryActionIndex]);
  const filteredAuditInventoryRows = useMemo(() => {
    const rows = auditInventoryData?.rows || [];
    const query = auditInventorySearch.trim().toLowerCase();
    const actionFilter = auditInventoryActionFilter.trim().toLowerCase();
    return rows.filter(row => {
      if (actionFilter && (row.values[auditInventoryActionIndex] || "").trim().toLowerCase() !== actionFilter) return false;
      if (!query) return true;
      return row.values.slice(0, auditInventoryActionIndex + 1).some(value => value.toLowerCase().includes(query));
    });
  }, [auditInventoryData?.rows, auditInventorySearch, auditInventoryActionFilter, auditInventoryActionIndex]);
  const sortedAuditInventoryRows = useMemo(() => {
    if (!auditInventorySort) return filteredAuditInventoryRows;
    const headerIndex = auditInventoryHeaders.findIndex(header => header.trim().toLowerCase().includes(auditInventorySort.key));
    if (headerIndex < 0) return filteredAuditInventoryRows;
    const direction = auditInventorySort.direction === "asc" ? 1 : -1;
    return [...filteredAuditInventoryRows].sort((a, b) => {
      const aValue = a.values[headerIndex] || "";
      const bValue = b.values[headerIndex] || "";
      if (auditInventorySort.key === "quantity") {
        return ((Number(aValue) || 0) - (Number(bValue) || 0)) * direction;
      }
      const aTime = new Date(aValue).getTime();
      const bTime = new Date(bValue).getTime();
      if (!Number.isNaN(aTime) && !Number.isNaN(bTime)) return (aTime - bTime) * direction;
      return aValue.localeCompare(bValue, undefined, { numeric: true, sensitivity: "base" }) * direction;
    });
  }, [filteredAuditInventoryRows, auditInventoryHeaders, auditInventorySort]);
  const auditInventoryPageSize = 100;
  const auditInventoryTotalPages = Math.max(1, Math.ceil(sortedAuditInventoryRows.length / auditInventoryPageSize));
  const safeAuditInventoryPage = Math.min(auditInventoryPage, auditInventoryTotalPages);
  const pagedAuditInventoryRows = useMemo(() => {
    const start = (safeAuditInventoryPage - 1) * auditInventoryPageSize;
    return sortedAuditInventoryRows.slice(start, start + auditInventoryPageSize);
  }, [sortedAuditInventoryRows, safeAuditInventoryPage]);
  useEffect(() => {
    if (auditInventoryPage > auditInventoryTotalPages) setAuditInventoryPage(auditInventoryTotalPages);
  }, [auditInventoryPage, auditInventoryTotalPages]);
  const sheetTotalPages = Math.max(1, Math.ceil(filteredSheetRows.length / PRODUCT_PERFORMANCE_PAGE_SIZE));
  const safeSheetPage = Math.min(sheetPage, sheetTotalPages);
  const pagedSheetRows = useMemo(() => {
    const start = (safeSheetPage - 1) * PRODUCT_PERFORMANCE_PAGE_SIZE;
    return filteredSheetRows.slice(start, start + PRODUCT_PERFORMANCE_PAGE_SIZE);
  }, [filteredSheetRows, safeSheetPage]);
  useEffect(() => {
    if (sheetPage > sheetTotalPages) setSheetPage(sheetTotalPages);
  }, [sheetPage, sheetTotalPages]);

  return (
    <PageLoadingBoundary skeletonKey="product_errors" name="Listing Maintenance" loading={tab === "dashboard" && loading && rows.length === 0} error={tab === "dashboard" && !!loadError && rows.length === 0} scope="page" tab={tab}>
<TableControlsWorkspace scope="product-errors">
<div className="w-full min-w-0 px-4 py-3 md:px-6">
      {/* Header */}
      <div className="mb-4 flex w-full items-center justify-between gap-6">
        <InventoryPageTitle><div className="min-w-0">
          <PanelTitle className="text-xl font-bold text-dark-text">Listing &amp; Competitor Tracking</PanelTitle>
          <p className="mt-0.5 text-xs text-dark-text3">Collect source data, find catalog gaps, and confirm what was listed</p>
        </div></InventoryPageTitle>
        <InventoryToolbar>
        {tab === "vendor_tracker" && (
          <div id="vendor-tracker-actions-slot" className="flex min-h-8 shrink-0 items-center justify-end gap-2" />
        )}
        {tab === "missing" && (
          <div id="missing-items-actions-slot" className="flex min-h-8 shrink-0 items-center justify-end gap-2" />
        )}
        </InventoryToolbar>
      </div>

      {/* Tabs */}
      <div className="mb-3 flex w-full border-b border-dark-border pb-0 empty:hidden">
        {!inPanel && <div className="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map(t => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={`shrink-0 whitespace-nowrap px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${
                tab === t.key
                  ? "bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px"
                  : "text-dark-text3 hover:text-dark-text2"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>}
      </div>

      {tabs.length === 0 && (
        <div role="status" className="rounded-md border border-dark-border bg-dark-bg2 p-6 text-sm text-dark-text2">
          No Listing Maintenance tabs are available for your account.
        </div>
      )}

      {/* DASHBOARD TAB */}
      {tab === "dashboard" && (
      <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="tdo-query-controls flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
            <input value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Search ID / title / code / country..."
              className="input-field pl-7 w-44 text-xs" />
          </div>
          <CustomDropdown appearance="input" ariaLabel="Country" value={countryFilter} onChange={value => { setCountryFilter(value); setPage(1); }} options={[{ value: "", label: "All Countries" }, ...["US", ...uniqueCountries.filter(country => country !== "US")].map(value => ({ value, label: value }))]} portal matchTriggerWidth />
          <CustomDropdown appearance="input" ariaLabel="Issue code" value={issueCodeFilter} onChange={value => { setIssueCodeFilter(value); setPage(1); }} options={[{ value: "", label: "All Issue Codes" }, ...dashboardOptions.issueCodes.map(option => ({ value: option.name, label: `${option.name} (${option.count})` }))]} portal matchTriggerWidth />
          <CustomDropdown appearance="input" ariaLabel="Approval" value={approvalFilter} onChange={value => { setApprovalFilter(value); setPage(1); }} options={[{ value: "", label: "All Approval" }, ...dashboardOptions.approvals.map(option => ({ value: option.name, label: `${option.name} (${option.count})` }))]} portal matchTriggerWidth />
          <CustomDropdown appearance="input" ariaLabel="Vendor" value={vendorFilter} onChange={value => { setVendorFilter(value); setPage(1); }} options={[{ value: "", label: "All Vendors" }, ...dashboardOptions.vendors.map(option => ({ value: option.name, label: `${option.name} (${option.count})` }))]} portal matchTriggerWidth />

          <ColumnVisibilityMenu menu="listing-maintenance" columns={ERROR_COLUMNS} isVisible={isColumnVisible} onToggle={toggleColumn} onReset={resetColumns} />
        </div>
        <div className="flex items-center gap-2 whitespace-nowrap">
          <span className="text-[10px] text-dark-text3">{total.toLocaleString()} products</span>
        </div>
      </div>

      <div className="card overflow-hidden">
        {loading ? (
          <TableSkeleton rows={8} cols={6} />
        ) : loadError && rows.length === 0 ? (
          <div className="py-16 flex flex-col items-center justify-center gap-3 text-center">
            <div className="text-xs font-medium text-amber-300">{loadError}</div>
            <button
              onClick={fetchData}
              className="inline-flex items-center gap-2 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2 text-xs font-semibold text-dark-text2 hover:border-indigo-500/40 hover:text-dark-text"
            >
              <RefreshCw size={13} />
              Retry
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className="py-16 text-center text-dark-text3 text-xs">No issues found</div>
        ) : (
          <div className="max-h-[calc(100vh-360px)] min-h-[560px] overflow-auto">
            <ColorableTable id="ProductErrorsPage-1" label="Product errors"><table className="w-full min-w-[1080px] text-xs">
              <thead className="sticky top-0 z-10 bg-dark-bg2">
                <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                  {isColumnVisible("product") && <th className="px-2 py-2.5 text-left font-semibold w-[260px]">Style</th>}
                  {isColumnVisible("vendor") && <th className="px-2 py-2.5 text-left font-semibold">Vendor</th>}
                  {isColumnVisible("country") && <th className="px-2 py-2.5 text-left font-semibold">Country</th>}
                  {isColumnVisible("size") && <th className="px-2 py-2.5 text-left font-semibold">Size</th>}
                  {isColumnVisible("issueCodes") && <th className="px-2 py-2.5 text-left font-semibold">Issue Code</th>}
                  {isColumnVisible("description") && <th className="px-2 py-2.5 text-left font-semibold">Description</th>}
                  {isColumnVisible("detail") && <th className="px-2 py-2.5 text-left font-semibold">Detail</th>}
                  {isColumnVisible("servability") && <th className="px-2 py-2.5 text-left font-semibold">Serv</th>}
                  {isColumnVisible("destination") && <th className="px-2 py-2.5 text-left font-semibold">Dest</th>}
                  {isColumnVisible("resolution") && <th className="px-2 py-2.5 text-left font-semibold">Resolution</th>}
                  {isColumnVisible("docs") && <th className="px-2 py-2.5 text-left font-semibold">Docs</th>}
                </tr>
              </thead>
              <tbody>
                {mergedIssueRows.map((entry, ri) => {
                  const group = entry.productGroup;
                  const row = entry.row;
                  const first = group[0];
                  const baseId = getBaseProductId(first["Product ID"] || row["Product ID"]);
                  let urls: string[] | undefined = undefined;
                  for (const item of group) {
                    const itemPid = item["Product ID"];
                    if (images[itemPid] && images[itemPid].length > 0) {
                      urls = images[itemPid];
                      break;
                    }
                  }

                  const vendor = deduped(group.map(r => r["Vendor"] || r["vendor"] || r["Vendor Name"])).filter(Boolean).join(", ");
                  const issueCode = String(row["Issue Code"] || "").trim();
                  const description = String(row["Description"] || "").trim();
                  const detail = String(row["Detail"] || "").trim();
                  const servability = String(row["Servability"] || "").trim();
                  const resolution = String(row["Resolution"] || "").trim();
                  const country = extractCountry(row["Product ID"]);
                  const size = extractSize(row["Title"], row["Product ID"]);
                  const topLink = getAdminLink(first["Product ID"] || row["Product ID"]);
                  const styleCode = extractStyle(first["Title"], first["Product ID"], first["Link"], first["Style"] || first["style"] || first["Style Number"]);

                  return (
                    <tr key={`${entry.key}-${ri}`} className={`${ri % 2 === 0 ? "bg-dark-bg2/70" : "bg-dark-bg2/35"} border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 h-10`}>
                      {isColumnVisible("product") && <td className="px-2 py-2">
                        <div className="flex items-center gap-3 min-w-0">
                          {urls && urls.length > 0 ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setLightbox({ productId: baseId, urls, index: 0 });
                              }}
                              className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-dark-border bg-dark-bg3 hover:border-indigo-500/60"
                            >
                              <ProductIssueImage urls={urls} className="h-full w-full object-cover" iconSize={14} />
                            </button>
                          ) : (
                            <div className="h-14 w-14 shrink-0 rounded-lg border border-dark-border bg-dark-bg3 flex items-center justify-center text-dark-text3">
                              <Search size={14} />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-start gap-2">
                              <span
                                className="text-left font-bold leading-snug text-indigo-600 dark:text-indigo-300"
                                title={cleanTitle(first["Title"])}
                              >
                                {styleCode || "-"}
                              </span>
                              {topLink && (
                                <a href={topLink} target="_blank" rel="noopener noreferrer" className="mt-0.5 shrink-0 text-dark-text3 hover:text-emerald-300" title="Open in Shopify admin">
                                  <ExternalLink size={12} />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>}
                      {isColumnVisible("vendor") && <td className="px-2 py-2 font-semibold text-dark-text2">
                        <span className="block max-w-[150px] truncate" title={vendor || ""}>{vendor || "-"}</span>
                      </td>}
                      {isColumnVisible("country") && <td className="px-2 py-2">
                        {country ? (
                          <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-[10px] font-semibold text-emerald-300">{country}</span>
                        ) : (
                          <span className="text-[11px] text-dark-text3">-</span>
                        )}
                      </td>}
                      {isColumnVisible("size") && <td className="px-2 py-2 font-semibold text-dark-text2">{size || "-"}</td>}
                      {isColumnVisible("issueCodes") && <td className="px-2 py-2">
                        {issueCode ? (
                          <button
                            onClick={() => setTextPopup({ title: "Issue Code", content: issueCode })}
                            className="max-w-[150px] truncate rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 font-mono text-[10px] text-dark-text2 hover:border-emerald-500/40 hover:text-emerald-300"
                            title={issueCode}
                          >
                            {issueCode}
                          </button>
                        ) : (
                          <span className="text-[11px] text-dark-text3">-</span>
                        )}
                      </td>}
                      {isColumnVisible("description") && <td className="px-2 py-2">
                        <button
                          onClick={() => setTextPopup({ title: "Description", content: description })}
                          className="max-w-[170px] truncate text-left text-[11px] text-dark-text2 hover:text-emerald-300"
                          title={description}
                        >
                          {description || "-"}
                        </button>
                      </td>}
                      {isColumnVisible("detail") && <td className="px-2 py-2">
                        <button
                          onClick={() => setTextPopup({ title: "Detail", content: detail })}
                          className="max-w-[190px] truncate text-left text-[11px] text-dark-text3 hover:text-emerald-300"
                          title={detail}
                        >
                          {detail || "-"}
                        </button>
                      </td>}
                      {isColumnVisible("servability") && <td className="px-2 py-2">
                        {servability ? (
                          <span className={`rounded-md border px-2 py-1 text-[10px] font-semibold ${
                            servability.toLowerCase() === "disapproved"
                              ? "border-red-500/30 bg-red-500/10 text-red-300"
                              : servability.toLowerCase() === "demoted"
                              ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                              : "border-dark-border bg-dark-bg3 text-dark-text3"
                          }`}>
                            {servability}
                          </span>
                        ) : (
                          <span className="text-[11px] text-dark-text3">-</span>
                        )}
                      </td>}
                      {isColumnVisible("destination") && <td className="px-2 py-2">
                        <div className="flex max-w-[210px] flex-wrap gap-1.5">
                          {entry.destinations.length ? entry.destinations.map((val, vi) => (
                            <span
                              key={vi}
                              className="rounded-md border border-sky-500/25 bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-300"
                              title={val}
                            >
                              {val}
                            </span>
                          )) : (
                            <span className="text-[11px] text-dark-text3">-</span>
                          )}
                        </div>
                      </td>}
                      {isColumnVisible("resolution") && <td className="px-2 py-2">
                        <button
                          onClick={() => setTextPopup({ title: "Resolution", content: resolution })}
                          className="max-w-[140px] truncate text-left text-[11px] text-dark-text2 hover:text-emerald-300"
                          title={resolution}
                        >
                          {resolution || "-"}
                        </button>
                      </td>}
                      {isColumnVisible("docs") && <td className="px-2 py-2">
                        <div className="flex flex-wrap gap-1">
                          {entry.docs.slice(0, 2).map((val, vi) => (
                            <a key={vi} href={val} target="_blank" rel="noopener noreferrer" className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] font-semibold text-emerald-600 hover:text-emerald-500 dark:text-emerald-300 dark:hover:text-emerald-200 hover:border-emerald-500/40">
                              Doc {vi + 1}
                            </a>
                          ))}
                          {entry.docs.length > 2 && <span className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text3">+{entry.docs.length - 2}</span>}
                        </div>
                      </td>}
                    </tr>
                  );
                })}
              </tbody>
            </table></ColorableTable>
          </div>
        )}
      </div>

      {/* Pagination */}
      {total > 0 && (
        <div className="flex items-center justify-start gap-4 text-xs text-dark-text3 px-1">
          <div className="flex items-center gap-1">
            <span className="text-[10px]">Go to</span>
            <input type="number" min={1} max={totalPages} value={page}
              onChange={e => { const v = parseInt(e.target.value); if (v >= 1 && v <= totalPages) setPage(v); }}
              className="input-field w-14 text-[11px] text-center" />
            <span className="text-[10px] text-dark-text3">of {totalPages} ({total.toLocaleString()} products)</span>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1}
              className="tdo-pager-btn">
              <ChevronLeft size={13} /> Prev
            </button>
            <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page >= totalPages}
              className="tdo-pager-btn">
              Next <ChevronRight size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Lightbox */}
      {lightbox && (
        <PageOverlay><div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm"
          onClick={() => setLightbox(null)}>
          <button onClick={() => setLightbox(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-black/40 text-white hover:bg-black/60 transition-colors z-10">
            <X size={20} />
          </button>
          <button onClick={e => { e.stopPropagation(); setLightbox(l => l ? { ...l, index: (l.index - 1 + l.urls.length) % l.urls.length } : null); }}
            className="absolute left-4 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/40 text-white hover:bg-black/60 transition-colors z-10">
            <ChevronLeft size={24} />
          </button>
          <button onClick={e => { e.stopPropagation(); setLightbox(l => l ? { ...l, index: (l.index + 1) % l.urls.length } : null); }}
            className="absolute right-4 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/40 text-white hover:bg-black/60 transition-colors z-10">
            <ChevronRight size={24} />
          </button>
          <div className="relative max-w-[90vw] max-h-[90vh]" onClick={e => e.stopPropagation()}>
            <img
              src={lightbox.urls[lightbox.index]}
              alt=""
              className="max-w-[90vw] max-h-[85vh] object-contain rounded-lg"
              onError={() => setLightbox(l => {
                if (!l || l.urls.length <= 1) return l;
                return { ...l, index: (l.index + 1) % l.urls.length };
              })}
            />
            <div className="absolute bottom-0 left-0 right-0 text-center text-white/70 text-[11px] py-2 bg-gradient-to-t from-black/40 to-transparent">
              {lightbox.index + 1} / {lightbox.urls.length}
            </div>
          </div>
        </div></PageOverlay>
      )}

      {/* Text popup */}
      {textPopup && (
        <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm"
          onClick={() => setTextPopup(null)}>
          <div className="bg-dark-bg2 border border-dark-border rounded-xl max-w-lg w-full mx-4 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-dark-border">
              <span className="text-xs font-semibold text-dark-text2 uppercase tracking-wide">{textPopup.title}</span>
              <button onClick={() => setTextPopup(null)}
                className="p-1 rounded-md hover:bg-dark-bg3 text-dark-text3 hover:text-dark-text transition-colors">
                <X size={14} />
              </button>
            </div>
            <div className="px-4 py-4 text-sm text-dark-text leading-relaxed max-h-[60vh] overflow-y-auto whitespace-pre-wrap break-words">
              {textPopup.content}
            </div>
          </div>
        </div></PageOverlay>
      )}
      </div>
      )}

      {/* TDO PRODUCT PERFORMANCE TAB */}
      {tab === "performance" && (
      <div className="space-y-4">
      <div className="rounded-xl border border-dark-border bg-dark-bg2/80 overflow-hidden">
        <div className="border-b border-dark-border px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[10px] text-dark-text3">
              {sheetLoading 
                ? (activeSheetStore === "ALL" ? "Loading All Channels..." : `Loading ${activeSheetStore}...`) 
                : `${activeSheetStore === "ALL" ? "All Channels" : activeSheetStore}: ${filteredSheetRows.length.toLocaleString()} of ${(sheetData?.rows.length || 0).toLocaleString()} rows`}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <CustomDropdown ariaLabel="Channel" portal matchTriggerWidth
                  value={activeSheetStore}
                  onChange={value => {
                    setActiveSheetStore(value as ProductPerformanceStore);
                    setSheetSearch("");
                    setTdoVendorFilter("");
                    setSheetIssueCodeFilter("");
                    setSheetPage(1);
                  }}
                  appearance="input" className="min-w-[140px]" options={[{ value: "ALL", label: "All Channels" }, ...PRODUCT_PERFORMANCE_STORES.map(value => ({ value, label: value }))]} />
              </div>
              <div className="relative">
                <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  value={sheetSearch}
                  onChange={e => { setSheetSearch(e.target.value); setSheetPage(1); }}
                  placeholder={activeSheetStore === "ALL" ? "Search All Channels..." : `Search ${activeSheetStore}...`}
                  className="input-field w-44 pl-7 text-xs"
                />
              </div>
              
              <CustomDropdown appearance="input" ariaLabel="Vendor" value={tdoVendorFilter} onChange={value => { setTdoVendorFilter(value); setSheetPage(1); }} options={[{ value: "", label: "All Vendors" }, ...tdoUniqueVendors.map(value => ({ value, label: value }))]} portal matchTriggerWidth />

              <CustomDropdown appearance="input" ariaLabel="Issue code" value={sheetIssueCodeFilter} onChange={value => { setSheetIssueCodeFilter(value); setSheetPage(1); }} options={[{ value: "", label: "All Issue Codes" }, ...sheetIssueCodeOptions.map(option => ({ value: option.name, label: `${option.name} (${option.count})` }))]} portal matchTriggerWidth />

              <ColumnVisibilityMenu menu="listing-maintenance-tdo" columns={(sheetData?.headers || []).map(key => ({ key, label: key }))} isVisible={key => !tdoHiddenColumns[key]} onToggle={toggleTdoColumn} onReset={resetTdoColumns} />
              <button disabled={Boolean(sheetLoading)} aria-busy={Boolean(sheetLoading)}
                type="button"
                onClick={() => fetchSheetData(activeSheetStore, true)}
                className="inline-flex items-center gap-2 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2 text-[11px] font-semibold text-dark-text2 hover:border-emerald-500/35 hover:text-dark-text"
              >
                <RefreshCw size={13} />
                {(sheetLoading) ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>
        </div>

        {sheetLoading ? (
          <TableSkeleton rows={8} cols={7} />
        ) : sheetError ? (
          <div className="flex flex-col items-center justify-center gap-3 px-4 py-12 text-center">
            <div className="text-xs font-medium text-amber-300">{sheetError}</div>
            <button
              type="button"
              onClick={() => fetchSheetData(activeSheetStore, true)}
              className="inline-flex items-center gap-2 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2 text-xs font-semibold text-dark-text2 hover:border-indigo-500/40 hover:text-dark-text"
            >
              <RefreshCw size={13} />
              Retry
            </button>
          </div>
        ) : !sheetData || sheetData.rows.length === 0 ? (
          <div className="py-12 text-center text-xs text-dark-text3">No sheet rows found</div>
        ) : filteredSheetRows.length === 0 ? (
          <div className="py-12 text-center text-xs text-dark-text3">No matching sheet rows</div>
        ) : (
          <>
            {productColumnError && (
              <div className="border-b border-red-500/20 bg-red-500/[0.04] px-4 py-2 text-xs text-red-300">
                {productColumnError}
              </div>
            )}
            <div className="max-h-[520px] overflow-auto">
              <ColorableTable id="ProductErrorsPage-2" label="Product performance"><table className="w-full min-w-[980px] text-xs">
                <thead className="sticky top-0 z-10 bg-dark-bg2">
                <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">

                  {sheetData.headers.map((header, index) => {
                    if (tdoHiddenColumns[header]) return null;
                    const isImageColumn = header.trim().toLowerCase() === "dress image";
                    const isLinkColumn = ["product url", "admin link"].includes(header.trim().toLowerCase());
                    const sortable = isSheetSortableColumn(index);
                    const column = sheetData.columns?.[index] || { name: header, col_index: index };
                    const canDelete = Boolean(canEditProductErrorSheet && column.col_index >= 0);
                    const isDeleting = productDeletingColumnIndex === column.col_index;
                    return (
                      <DeletableColumnHeader
                        key={`${header}-${index}`}
                        column={column}
                        label={header || `Column ${index + 1}`}
                        canDelete={canDelete}
                        isDeleting={isDeleting}
                        deleteDisabled={productDeletingColumnIndex !== null}
                        onDelete={deleteProductColumn}
                        className={`group ${isImageColumn ? "min-w-[96px] w-[96px]" : isLinkColumn ? "min-w-[72px] w-[72px]" : "min-w-[150px]"} px-3 py-3 text-left font-medium`}
                      >
                        {sortable ? (
                          <button type="button" onClick={() => toggleSheetSort(index)} className="inline-flex min-w-0 max-w-full items-center gap-1 text-left hover:text-emerald-300">
                            <span className="truncate">{header || `Column ${index + 1}`}</span>
                            {sheetSortIcon(index)}
                          </button>
                        ) : (
                          <span className="truncate">{header || `Column ${index + 1}`}</span>
                        )}
                      </DeletableColumnHeader>
                    );
                  })}
                  <AddColumnHeader
                    canEdit={canEditProductErrorSheet}
                    onAdd={addProductColumn}
                    onError={setProductColumnError}
                    onStart={() => setProductColumnError("")}
                    thClassName="px-3 py-3 text-right"
                  />
                </tr>
              </thead>
              <tbody className="divide-y divide-dark-border/50">
                {pagedSheetRows.map(row => (
                  <tr key={row.sheet_row} className="transition-colors hover:bg-dark-bg3/50 h-[52px]">

                    {sheetData.headers.map((header, colIndex) => {
                      if (tdoHiddenColumns[header]) return null;
                      const column = sheetData.columns?.[colIndex] || { name: header, col_index: colIndex };
                      const value = row.values[colIndex] || "";
                      const realColIndex = Number(column.col_index);
                      const sheetKey = productSheetKeyForRow(row);
                      const sheetRow = productSheetRowForRow(row);
                      const canEditCell = Boolean(
                        canEditProductErrorSheet &&
                        sheetKey &&
                        Number.isFinite(sheetRow) &&
                        Number.isFinite(realColIndex) &&
                        realColIndex >= 0 &&
                        (row.source === "sheet" || !row.source)
                      );
                      const editKey = `${sheetKey}:${sheetRow}:${realColIndex}`;
                      const isSaving = productSavingCell === editKey;
                      const isImageColumn = header.trim().toLowerCase() === "dress image";
                      const isLinkColumn = ["product url", "admin link"].includes(header.trim().toLowerCase());
                      return (
                        <td key={`${row.sheet_row}-${colIndex}`} className={`${isImageColumn ? "w-[96px]" : isLinkColumn ? "w-[72px]" : "max-w-[280px]"} px-2 py-2 text-dark-text2`}>
                          {isImageColumn ? (
                            isUrl(value) ? (
                              <div className="relative group">
                                <div className="h-14 w-14 overflow-hidden rounded-lg border border-dark-border bg-dark-bg3 cursor-pointer"
                                  onClick={() => setEnlargedImg(value)}
                                >
                                  <img src={value} alt="Dress" className="h-full w-full object-cover" loading="lazy" />
                                </div>
                                {/* Hover preview */}
                                <div className="hidden group-hover:block absolute z-30 left-16 top-0 w-40 h-52 rounded-xl overflow-hidden border border-dark-border shadow-2xl bg-dark-bg3">
                                  <img src={value} alt="Dress" className="h-full w-full object-cover" />
                                </div>
                              </div>
                            ) : (
                              <div className="flex h-14 w-14 items-center justify-center rounded-lg border border-dark-border bg-dark-bg3 text-[10px] text-dark-text3">
                                -
                              </div>
                            )
                          ) : (
                            <div className="relative">
                              <input
                                key={`${editKey}:${value}`}
                                defaultValue={value}
                                disabled={!canEditCell || isSaving}
                                onBlur={(event) => {
                                  const next = event.currentTarget.value;
                                  if (next !== value) saveProductCell(sheetKey, sheetRow, realColIndex, next);
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                  }
                                  if (event.key === "Escape") {
                                    event.preventDefault();
                                    event.currentTarget.value = value;
                                    event.currentTarget.blur();
                                  }
                                }}
                                className="min-h-8 w-44 rounded-md border border-transparent bg-transparent px-2 py-1 text-[11px] text-dark-text2 outline-none transition-colors placeholder:text-dark-text3/50 hover:border-dark-border/70 hover:bg-dark-bg3 focus:border-indigo-400 focus:bg-dark-bg3 disabled:cursor-default disabled:opacity-100"
                                placeholder="-"
                                title={value}
                              />
                              {isSaving && <span role="status" className="absolute right-2 top-2 text-dark-accent text-[9px]">Saving…</span>}
                            </div>
                          )}
                        </td>
                      );
                    })}
                    <td className="px-2 py-2" />
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>
          {filteredSheetRows.length > PRODUCT_PERFORMANCE_PAGE_SIZE && (
            <div className="flex items-center justify-between gap-3 border-t border-dark-border bg-dark-bg2 px-4 py-3 text-[11px] text-dark-text3">
              <span>
                Showing {((safeSheetPage - 1) * PRODUCT_PERFORMANCE_PAGE_SIZE + 1).toLocaleString()}-{Math.min(safeSheetPage * PRODUCT_PERFORMANCE_PAGE_SIZE, filteredSheetRows.length).toLocaleString()} of {filteredSheetRows.length.toLocaleString()}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSheetPage(page => Math.max(1, page - 1))}
                  disabled={safeSheetPage <= 1}
                  className="tdo-pager-btn"
                >
                  Prev
                </button>
                <span className="font-semibold text-dark-text2">{safeSheetPage} / {sheetTotalPages}</span>
                <button
                  type="button"
                  onClick={() => setSheetPage(page => Math.min(sheetTotalPages, page + 1))}
                  disabled={safeSheetPage >= sheetTotalPages}
                  className="tdo-pager-btn"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}
      </div>

      </div>
      )}

      {tab === "vendor_tracker" && (
        <LazyPane label="vendor tracker page"><VendorTrackerPage
          embedded
          listingMaintenance
          canViewDetails={canFeature("vendor_details")}
          canEditDetails={Boolean(auth?.canEdit?.("product_errors"))}
          tableUser={auth.user}
          canManageVisibility={canFeature("vendor_visibility")}
          canSync={canFeature("vendor_sync")}
        /></LazyPane>
      )}
      {tab === "incoming" && (
        <LazyPane label="incoming batch tab"><IncomingBatchTab
          canViewDetails={canFeature("incoming_details")}
          canCreate={canFeature("incoming_create")}
          canEdit={canFeature("incoming_edit")}
          canViewOperator={canFeature("incoming_operator") && isDashboardTabOn(dashboards, "product_errors", "incoming_operator")}
          canViewManager={canFeature("incoming_manager") && isDashboardTabOn(dashboards, "product_errors", "incoming_manager")}
          canViewMe={canFeature("incoming_me") && isDashboardTabOn(dashboards, "product_errors", "incoming_me")}
        /></LazyPane>
      )}
      {tab === "listing_health" && (
        <LazyPane label="google listing health tab"><GoogleListingHealthTab
          auth={auth}
          canViewDetails={canFeature("listing_health_details")}
          canViewFix={canFeature("listing_health_fix") && isDashboardTabOn(dashboards, "product_errors", "listing_health_fix")}
          canViewAssign={canFeature("listing_health_assignment") && isDashboardTabOn(dashboards, "product_errors", "listing_health_assign")}
          canAssign={canFeature("listing_health_assign")}
          canViewGmc={canFeature("listing_health_gmc") && isDashboardTabOn(dashboards, "product_errors", "listing_health_gmc")}
          canRefresh={canFeature("listing_health_refresh")}
        /></LazyPane>
      )}
      {/* INVENTORY UPDATE TAB */}
      {tab === "inventory-update" && <LazyPane label="inventory update tab"><InventoryUpdateTab /></LazyPane>}
      {/* AUDIT INVENTORY TAB */}
      {tab === "audit-inventory" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
            <div>
              <h2 className="text-sm font-bold text-dark-text">Audit Inventory</h2>
              <p className="mt-0.5 text-[11px] text-dark-text3">
                Sheet data shown as an app table{auditInventoryFetchedAt ? ` - updated ${formatDateTime(auditInventoryFetchedAt)}` : ""}.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  value={auditInventorySearch}
                  onChange={e => { setAuditInventorySearch(e.target.value); setAuditInventoryPage(1); }}
                  placeholder="Search SKU, action, date..."
                  className="input-field w-56 pl-7 text-xs"
                />
                {auditInventorySearch && (
                  <button
                    type="button"
                    onClick={() => setAuditInventorySearch("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3 hover:text-dark-text2"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              <CustomDropdown appearance="input" ariaLabel="Filter by action" value={auditInventoryActionFilter} onChange={value => { setAuditInventoryActionFilter(value); setAuditInventoryPage(1); }} options={[{ value: "", label: "All Actions" }, ...auditInventoryActionOptions.map(value => ({ value, label: value }))]} portal matchTriggerWidth />
              <button aria-busy={Boolean(auditInventoryLoading)}
                type="button"
                onClick={loadAuditInventorySheet}
                disabled={auditInventoryLoading}
                className="btn-primary inline-flex items-center gap-2 disabled:opacity-60"
              >
                <RefreshCw size={12} />
                {(auditInventoryLoading) ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>

          <div className="card overflow-hidden p-0 border-dark-border/80">
            {auditInventoryLoading && !auditInventoryData ? (
              <TableSkeleton rows={8} cols={6} />
            ) : auditInventoryError ? (
              <div className="flex h-56 flex-col items-center justify-center gap-3 text-xs text-red-300">
                <div>{auditInventoryError}</div>
                <button type="button" onClick={loadAuditInventorySheet} className="btn-secondary">Try again</button>
              </div>
            ) : auditInventoryData ? (
              <>
                <div className="flex items-center justify-between border-b border-dark-border px-4 py-2 text-[10px] text-dark-text3">
                  <span>{filteredAuditInventoryRows.length.toLocaleString()} rows</span>
                  <span>{auditInventoryData.sheet_title}</span>
                </div>
                <div className="max-h-[calc(100vh-330px)] min-h-[520px] overflow-auto">
                  <ColorableTable id="ProductErrorsPage-3" label="Audit inventory"><table className="w-full min-w-[620px] table-fixed text-xs">
                    <thead className="sticky top-0 z-10 bg-dark-bg2 backdrop-blur">
                      <tr className="border-b-2 border-dark-border text-left text-[10px] uppercase tracking-wide text-dark-text3">
                        {auditInventoryHeaders.map((header, index) => {
                          const lowerHeader = header.trim().toLowerCase();
                          const sortKey = lowerHeader.includes("quantity") ? "quantity" : lowerHeader.includes("date") ? "date" : null;
                          const active = sortKey && auditInventorySort?.key === sortKey;
                          return (
                          <th key={`${header}-${index}`} className={`${index === 0 ? "w-[220px]" : index === 1 ? "w-[90px] text-right" : index === 2 ? "w-[120px]" : index === 3 ? "w-[150px]" : "w-[220px]"} px-2 py-2.5 font-semibold`}>
                            {sortKey ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setAuditInventorySort(prev => prev?.key === sortKey ? { key: sortKey, direction: prev.direction === "asc" ? "desc" : "asc" } : { key: sortKey, direction: "asc" });
                                  setAuditInventoryPage(1);
                                }}
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-1 transition-colors hover:bg-dark-bg3 hover:text-dark-text2 ${active ? "text-indigo-300" : ""} ${index === 1 ? "ml-auto" : ""}`}
                              >
                                {header}{active ? (auditInventorySort?.direction === "asc" ? " ^" : " v") : " <>"}
                              </button>
                            ) : (
                              header
                            )}
                          </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-dark-border/50">
                      {filteredAuditInventoryRows.length === 0 ? (
                        <tr>
                          <td colSpan={Math.max(1, auditInventoryHeaders.length)} className="px-4 py-12 text-center text-dark-text3">
                            No audit inventory rows found.
                          </td>
                        </tr>
                      ) : pagedAuditInventoryRows.map(row => (
                        <tr key={row.sheet_row} className="hover:bg-dark-bg3/50 transition-colors h-10">
                          {auditInventoryHeaders.map((header, index) => {
                            const value = row.values[index] || "";
                            const isQty = header.toLowerCase().includes("quantity");
                            const isAction = header.toLowerCase() === "action";
                            const action = value.toLowerCase();
                            const actionClass = action.includes("not found")
                              ? "border-orange-500/30 bg-orange-500/15 text-orange-300"
                              : action.includes("replaced")
                                ? "border-sky-500/30 bg-sky-500/15 text-sky-300"
                                : action.includes("added")
                                  ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                                  : action.includes("removed")
                                    ? "border-red-500/30 bg-red-500/15 text-red-300"
                                    : "border-dark-border bg-dark-bg3 text-dark-text2";
                            return (
                              <td key={`${row.sheet_row}-${index}`} className={`${isQty ? "text-right tabular-nums" : "text-left"} px-2 py-2 align-middle text-dark-text2`}>
                                {isAction && value ? (
                                  <span className={`inline-flex max-w-full rounded-md border px-2 py-1 text-[10px] font-bold ${actionClass}`}>
                                    <span className="truncate">{value}</span>
                                  </span>
                                ) : (
                                  <span className="block whitespace-normal break-words" title={value}>{value || "-"}</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table></ColorableTable>
                </div>
                {filteredAuditInventoryRows.length > auditInventoryPageSize && (
                  <div className="flex items-center justify-between gap-3 border-t border-dark-border bg-dark-bg2 px-4 py-3 text-[11px] text-dark-text3">
                    <span>
                      Showing {((safeAuditInventoryPage - 1) * auditInventoryPageSize + 1).toLocaleString()}-{Math.min(safeAuditInventoryPage * auditInventoryPageSize, filteredAuditInventoryRows.length).toLocaleString()} of {filteredAuditInventoryRows.length.toLocaleString()}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setAuditInventoryPage(page => Math.max(1, page - 1))}
                        disabled={safeAuditInventoryPage <= 1}
                        className="tdo-pager-btn"
                      >
                        Prev
                      </button>
                      <span className="font-semibold text-dark-text2">{safeAuditInventoryPage} / {auditInventoryTotalPages}</span>
                      <button
                        type="button"
                        onClick={() => setAuditInventoryPage(page => Math.min(auditInventoryTotalPages, page + 1))}
                        disabled={safeAuditInventoryPage >= auditInventoryTotalPages}
                        className="tdo-pager-btn"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex h-56 items-center justify-center text-xs text-dark-text3">No data loaded.</div>
            )}
          </div>
        </div>
      )}
      {/* LISTING TAB */}
      {tab === "listing" && <LazyPane label="listing page"><ListingPage auth={auth as any} embedded /></LazyPane>}
      {tab === "listing_queue" && (
        <div className="h-[calc(100vh-190px)] min-h-[600px] overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
          <LazyPane label="listing queue tab"><ListingQueueTab /></LazyPane>
        </div>
      )}
      {tab === "vendor_coverage" && (
        <div className="h-[calc(100vh-190px)] min-h-[600px] overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
          <LazyPane label="vendor coverage tab"><VendorCoverageTab /></LazyPane>
        </div>
      )}
      {/* ALL OOS ITEMS TAB */}
      {tab === "oos-items" && <LazyPane label="warehouse page"><WarehousePage auth={auth} embedded initialTab="oos_details" /></LazyPane>}
      {/* MISSING TAB */}
      {tab === "missing" && (
        <LazyPane label="missing items tab"><MissingItemsTab
          canViewItems={canFeature("missing") && isDashboardTabOn(dashboards, "product_errors", "missing_items")}
          canViewDetails={canFeature("missing_details")}
          canSync={canFeature("missing_sync")}
          canResolve={canFeature("missing_resolve")}
          canViewSources={canFeature("missing_sources") && isDashboardTabOn(dashboards, "product_errors", "missing_sources")}
          canExport={canFeature("missing_export")}
        /></LazyPane>
      )}

      {/* CONNECTION SHEET TAB */}
      {tab === "connection_sheet" && (() => {
        // Helper: shared matrix table renderer
        function CsMatrix({ cols }: { cols: { header: string; source: string; note?: string; updatedAt: string }[] }) {
          return (
            <div className="overflow-x-auto">
              <ColorableTable id="ProductErrorsPage-4" label="Connection sheet"><table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] font-semibold text-dark-text2">
                    <th className="px-2 py-2.5 min-w-[120px] sticky left-0 bg-dark-bg2 z-10">Name</th>
                    {cols.map(c => (
                      <th key={c.header} className="px-2 py-2.5 min-w-[130px] whitespace-nowrap">{c.header}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-dark-border/50 text-dark-text">
                  <tr className="hover:bg-dark-bg3/50 transition-colors h-10">
                    <td className="px-2 py-2 font-semibold text-dark-text sticky left-0 bg-dark-bg2">Connection</td>
                    {cols.map(c => (
                      <td key={c.header} className="px-2 py-2">
                        <div className="text-dark-text2">{c.source}</div>
                        {c.note && <div className="text-[10px] text-dark-text3 mt-0.5">{c.note}</div>}
                      </td>
                    ))}
                  </tr>
                  <tr className="hover:bg-dark-bg3/50 transition-colors h-10">
                    <td className="px-2 py-2 font-semibold text-dark-text sticky left-0 bg-dark-bg2">Updated At</td>
                    {cols.map(c => (
                      <td key={c.header} className="px-2 py-2 text-dark-text2 tabular-nums">{c.updatedAt || "-"}</td>
                    ))}
                  </tr>
                </tbody>
              </table></ColorableTable>
            </div>
          );
        }

        // Timestamps
        const vendorUpdatedAt = vendorListFetchedAt ? formatDateTime(vendorListFetchedAt) : "-";
        const missingUpdatedAt = missingSyncedAt ? formatDateTime(missingSyncedAt) : "-";
        const dashboardUpdatedAt = (() => {
          if (dashboardFetchedAt) return formatDateTime(dashboardFetchedAt);
          try {
            for (let i = 0; i < localStorage.length; i++) {
              const key = localStorage.key(i);
              if (key?.startsWith(PRODUCT_ERRORS_CACHE_PREFIX)) {
                const item = localStorage.getItem(key);
                if (item) {
                  const parsed = JSON.parse(item);
                  if (parsed?.cachedAt) return formatDateTime(new Date(parsed.cachedAt).toISOString());
                }
              }
            }
          } catch { /* ignore */ }
          return "-";
        })();
        const sheetUpdatedAt = sheetFetchedAt ? formatDateTime(sheetFetchedAt) : "-";
        const listingUpdatedAt = (() => {
          try {
            const cached = localStorage.getItem("listing_overview_cache_v1");
            if (cached) {
              const parsed = JSON.parse(cached);
              if (parsed?.savedAt) return formatDateTime(new Date(parsed.savedAt).toISOString());
            }
          } catch { /* ignore */ }
          return "-";
        })();
        const oosUpdatedAt = oosListFetchedAt ? formatDateTime(oosListFetchedAt) : "-";
        const auditInventoryUpdatedAt = auditInventoryFetchedAt ? formatDateTime(auditInventoryFetchedAt) : "-";

        // Column definitions per sub-tab
        const auditInventoryCols = [
          { header: "SKU", source: "Google Sheets (Audit Inventory Sheet)", updatedAt: auditInventoryUpdatedAt },
          { header: "Quantity", source: "Google Sheets (Audit Inventory Sheet)", updatedAt: auditInventoryUpdatedAt },
          { header: "Date", source: "Google Sheets (Audit Inventory Sheet)", updatedAt: auditInventoryUpdatedAt },
          { header: "Action", source: "Google Sheets (Audit Inventory Sheet)", updatedAt: auditInventoryUpdatedAt },
        ];
        const vendorCols = [
          { header: "Designer", source: "Google Sheets", updatedAt: vendorUpdatedAt },
          { header: "Current Date", source: "System (server date)", updatedAt: "-" },
          { header: "Last Checked SKU", source: "Google Sheets", updatedAt: vendorUpdatedAt },
          { header: "Days Ago (SKU)", source: "Calculated (Google Sheets)", note: "Today − Last Checked SKU", updatedAt: vendorUpdatedAt },
          { header: "Last Checked Inventory 1", source: "Google Sheets", updatedAt: vendorUpdatedAt },
          { header: "Days Ago (Inv 1)", source: "Calculated (Google Sheets)", note: "Today − Last Checked Inv 1", updatedAt: vendorUpdatedAt },
          { header: "Total Inv", source: "Google Sheets", updatedAt: vendorUpdatedAt },
          { header: "Last Checked Inventory 2", source: "Google Sheets", updatedAt: vendorUpdatedAt },
          { header: "Days Ago (Inv 2)", source: "Calculated (Google Sheets)", note: "Today − Last Checked Inv 2", updatedAt: vendorUpdatedAt },
          { header: "New SKUs", source: "Google Sheets", updatedAt: vendorUpdatedAt },
          { header: "Frequency", source: "Google Sheets", updatedAt: vendorUpdatedAt },
          { header: "File Location", source: "Google Sheets", updatedAt: vendorUpdatedAt },
          { header: "Priority", source: "Google Sheets", updatedAt: vendorUpdatedAt },
        ];

        const listingCols = [
          { header: "Product / Title", source: "Google Sheets", updatedAt: listingUpdatedAt },
          { header: "Status", source: "Google Sheets", updatedAt: listingUpdatedAt },
          { header: "Style Number", source: "Google Sheets", updatedAt: listingUpdatedAt },
          { header: "Size", source: "Google Sheets", updatedAt: listingUpdatedAt },
          { header: "Price", source: "Google Sheets", updatedAt: listingUpdatedAt },
          { header: "Listing Link", source: "Google Sheets", updatedAt: listingUpdatedAt },
          { header: "Image", source: "Shopify", note: "Fetched via style number lookup", updatedAt: listingUpdatedAt },
        ];

        const oosOverviewCols = [
          { header: "Vendor", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "SKU", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Date Reported", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Qty", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "New (24h)", source: "Calculated (Google Sheets)", note: "Count of rows with Date Reported in last 24 h", updatedAt: oosUpdatedAt },
          { header: "New (7d)", source: "Calculated (Google Sheets)", note: "Count of rows with Date Reported in last 7 d", updatedAt: oosUpdatedAt },
          { header: "New (14d)", source: "Calculated (Google Sheets)", note: "Count of rows with Date Reported in last 14 d", updatedAt: oosUpdatedAt },
        ];

        const oosDetailCols = [
          { header: "Image", source: "Shopify", note: "Fetched via style number lookup", updatedAt: oosUpdatedAt },
          { header: "Order No", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "SKU", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Order Date", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Date Reported (OOS)", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Vendor", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Qty", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Inventory", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Confirmed by Manu", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Recount", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
          { header: "Note", source: "Google Sheets (OOS Sheet)", updatedAt: oosUpdatedAt },
        ];

        const errorOverviewCols = [
          { header: "Style", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
          { header: "Vendor", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
          { header: "Country", source: "Calculated (Google Merchant Center)", note: "ISO country suffix parsed from Product ID", updatedAt: dashboardUpdatedAt },
          { header: "Size", source: "Calculated (Google Merchant Center)", note: "Last segment of variant title from GMC", updatedAt: dashboardUpdatedAt },
          { header: "Issue Code", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
          { header: "Description", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
          { header: "Detail", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
          { header: "Servability", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
          { header: "Destination", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
          { header: "Resolution", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
          { header: "Docs", source: "Google Merchant Center", updatedAt: dashboardUpdatedAt },
        ];

        const productErrorCols = [
          { header: "Style Number", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
          { header: "Product URL", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
          { header: "Dress Image", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
          { header: "Admin Link", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
          { header: "Vendor", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
          { header: "Issue Code", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
          { header: "Date Created", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
          { header: "Last Updated", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
          { header: "Store", source: "Google Sheets (Product Error Sheet)", updatedAt: sheetUpdatedAt },
        ];

        const missingCols = [
          { header: "Style", source: "Google Sheets (Competitor Tracker)", note: "Vendor tabs + Sheet1 (LaDivine)", updatedAt: missingUpdatedAt },
          { header: "Vendor", source: "Google Sheets (Competitor Tracker)", note: "Vendor column, falling back to the tab name", updatedAt: missingUpdatedAt },
          { header: "Competitor", source: "Calculated (Competitor URL)", note: "Derived from the URL domain, not the tab layout", updatedAt: missingUpdatedAt },
          { header: "Status", source: "Calculated (Google Sheets)", note: "NOT CARRIED, or CARRY* with a non-empty missing-colours column", updatedAt: missingUpdatedAt },
          { header: "Missing Colors", source: "Google Sheets (Competitor Tracker)", note: "Missing TDO Colors / tdo_colors_missing", updatedAt: missingUpdatedAt },
          { header: "Competitor Price", source: "Google Sheets (Competitor Tracker)", note: "First value where the cell lists one price per variant", updatedAt: missingUpdatedAt },
          { header: "TDO Price", source: "Google Sheets (Competitor Tracker)", updatedAt: missingUpdatedAt },
          { header: "Source 1 / Source 2", source: "Google Sheets (Verified Sources Index)", note: "106 vendors, 2 verified sources each", updatedAt: missingUpdatedAt },
          { header: "First Seen", source: "Calculated (sync)", note: "Set once on insert; never moved by a re-sync", updatedAt: missingUpdatedAt },
        ];

        const CS_SUB_TABS = [
          { key: "vendor_list", label: "Vendor List" },
          { key: "missing", label: "Missing" },
          ...((auth.canSubViewProductErrorsAuditInventory?.("product_errors") ?? true) ? [{ key: "audit_inventory", label: "Audit Inventory" } as const] : []),
          ...((auth.canSubViewProductErrorsListing?.("product_errors") ?? true) ? [{ key: "listing", label: "Listing" } as const] : []),
          ...((auth.canSubViewProductErrorsOos?.("product_errors") ?? true) ? [{ key: "oos", label: "OOS" } as const] : []),
          ...((auth.canSubViewProductErrorsErrorOverview?.("product_errors") ?? true) ? [{ key: "error_overview", label: "Error Overview" } as const] : []),
          ...((auth.canSubViewProductErrorsProductError?.("product_errors") ?? true) ? [{ key: "product_error", label: "Product Error" } as const] : []),
        ] as const;

        const CS_OOS_SUB_TABS = [
          { key: "oos_summary", label: "OOS Overview" },
          { key: "oos_details", label: "All OOS Items" },
        ] as const;

        return (
          <div className="space-y-4">
            {/* Sub-tab bar */}
            <div className="flex gap-1 border-b border-dark-border">
              {CS_SUB_TABS.map(t => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setCsSubTab(t.key)}
                  className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors border-t border-x border-transparent ${
                    csSubTab === t.key
                      ? "bg-dark-bg2 text-dark-text border-dark-border border-b-dark-bg2 -mb-px"
                      : "text-dark-text3 hover:text-dark-text2"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* VENDOR LIST sub-tab */}
            {csSubTab === "vendor_list" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix cols={vendorCols} />
              </div>
            )}


            {/* MISSING sub-tab */}
            {csSubTab === "missing" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix cols={missingCols} />
              </div>
            )}

            {/* AUDIT INVENTORY sub-tab */}
            {csSubTab === "audit_inventory" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix cols={auditInventoryCols} />
              </div>
            )}
            {/* LISTING sub-tab */}
            {csSubTab === "listing" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix cols={listingCols} />
              </div>
            )}

            {/* OOS sub-tab (with nested sub-tabs) */}
            {csSubTab === "oos" && (
              <div className="space-y-3">
                <div className="flex gap-1 border-b border-dark-border/60">
                  {CS_OOS_SUB_TABS.map(t => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setCsOosSubTab(t.key)}
                      className={`px-3 py-1.5 text-[11px] font-medium rounded-t-lg transition-colors border-t border-x border-transparent ${
                        csOosSubTab === t.key
                          ? "bg-dark-bg2 text-dark-text border-dark-border border-b-dark-bg2 -mb-px"
                          : "text-dark-text3 hover:text-dark-text2"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                  {csOosSubTab === "oos_summary" && <CsMatrix cols={oosOverviewCols} />}
                  {csOosSubTab === "oos_details" && <CsMatrix cols={oosDetailCols} />}
                </div>
              </div>
            )}

            {/* ERROR OVERVIEW sub-tab */}
            {csSubTab === "error_overview" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix cols={errorOverviewCols} />
              </div>
            )}

            {/* PRODUCT ERROR sub-tab */}
            {csSubTab === "product_error" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix cols={productErrorCols} />
              </div>
            )}
          </div>
        );
      })()}

      {/* CONNECTIONS TAB */}
      {tab === "connections" && (
        <div className="space-y-4 mt-1">
          <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
            <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
            <div>
              <h4 className="text-xs font-semibold text-indigo-400 tracking-wide">Connection Diagnostics</h4>
              <p className="text-[11px] text-dark-text3 mt-0.5">
                This page pulls merchant product data from the following integrations and APIs.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">

            {/* Google Sheets API */}
            <div className="card border-dark-border hover:border-emerald-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-emerald-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Product error data source</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Reads product error batch files exported from Google Merchant Center for merchant issue tracking and analysis.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Product Errors", "Audit Inventory", "Issue tracking", "Batch import", "TDO Product Performance"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Sheets</div>
                <a
                  href={PRODUCT_ERRORS_SHEET_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/15"
                >
                  TDO Product Performance Sheet
                  <ExternalLink size={10} />
                </a>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Auth:</span>
                  <span className="text-dark-text2 font-semibold text-right">Service Account</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Scope:</span>
                  <span className="text-dark-text2 font-semibold text-right">Merchant error exports</span>
                </div>
              </div>
            </div>

            {/* Competitor Tracker - Missing */}
            <div className="card border-dark-border hover:border-rose-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-rose-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-rose-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Competitor Tracker &mdash; Missing</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Walks every vendor tab and keeps only the actionable gaps &mdash; styles we do not carry and styles short of colours. Manual Review tabs are ignored by design.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  <span key="Missing tab" className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">Missing tab</span>
                  <span key="Colour matrix" className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">Colour matrix</span>
                  <span key="Not Carried" className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">Not Carried</span>
                  <span key="Missing Colors" className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">Missing Colors</span>
                </div>
              </div>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Sheets</div>
                <a
                  href={COMPETITOR_TRACKER_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-1 text-[10px] font-bold text-rose-300 hover:bg-rose-500/15"
                >
                  Competitor Tracker
                  <ExternalLink size={10} />
                </a>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Auth:</span>
                  <span className="text-dark-text2 font-semibold text-right">Service Account</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Refresh:</span>
                  <span className="text-dark-text2 font-semibold text-right">Monthly (1st, 03:00 UTC) + manual</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Last synced:</span>
                  <span className="text-dark-text2 font-semibold text-right">{missingSyncedAt ? formatDateTime(missingSyncedAt) : "-"}</span>
                </div>
              </div>
            </div>

            {/* Verified Sources Index */}
            <div className="card border-dark-border hover:border-teal-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-teal-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-teal-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Verified Sources Index</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                The vendor roster and the two verified sources each one is checked against. Read live by the Verified Sources sub-tab, never cached into the mirror.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  <span key="Verified Sources sub-tab" className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">Verified Sources sub-tab</span>
                  <span key="Coverage (tracked vs not)" className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">Coverage (tracked vs not)</span>
                  <span key="Source 1 / Source 2" className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">Source 1 / Source 2</span>
                </div>
              </div>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Sheets</div>
                <a
                  href={VERIFIED_SOURCES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-teal-500/25 bg-teal-500/10 px-2 py-1 text-[10px] font-bold text-teal-300 hover:bg-teal-500/15"
                >
                  Verified Sources
                  <ExternalLink size={10} />
                </a>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Auth:</span>
                  <span className="text-dark-text2 font-semibold text-right">Service Account</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Vendors:</span>
                  <span className="text-dark-text2 font-semibold text-right">106 listed / 10 tracked</span>
                </div>
              </div>
            </div>

            {/* Merchant API Token */}
            <div className="card border-dark-border hover:border-amber-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                    <ShieldAlert size={15} className="text-amber-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Merchant API Token</h4>
                    <p className="text-[9px] text-dark-text3">Content API for Shopping</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Authenticates requests to the Google Merchant Center Content API to fetch product statuses, item-level issues, and destination disapprovals per market.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Product status fetch", "Item issues", "Batch sync"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>

              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Merchant ID env:</span>
                  <span className="text-dark-text2 font-semibold font-mono text-right">MERCHANT_ID</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">API scope:</span>
                  <span className="text-dark-text2 font-semibold text-right">content.readonly</span>
                </div>
              </div>
            </div>

            {/* ── Vendor List connections (moved from the Vendor List page) ── */}

            {/* Google Sheets API — Vendor List import */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-emerald-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Vendor List import</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Pulls vendor tracking data directly from the Google Sheets vendor update status spreadsheet.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Vendor List Overview", "Stale updates tracking", "Frequency monitoring"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Vendor List Sheet:</span>
                  <a href="https://docs.google.com/spreadsheets/d/1CDCTVPLQEFc0e4A1xs27MC_PAB0ikWcShApWIIic7HU/edit" target="_blank" rel="noopener noreferrer"
                    className="text-emerald-600 hover:text-emerald-500 dark:text-emerald-400 dark:hover:text-emerald-300 font-semibold flex items-center gap-1 underline">
                    Open <ExternalLink size={10} />
                  </a>
                </div>
              </div>
            </div>

            {/* Inventory Update Sheet */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-sky-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-sky-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Inventory Update Sheet</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Pulls inventory update rows from the master inventory Google Sheet used by the Inventory Update tab.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Inventory Update tab", "Freshdesk links", "Status updates"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Inventory Update Sheet:</span>
                  <a href="https://docs.google.com/spreadsheets/d/1ikSvGcHWOOQ6gsXKLoafMrqN_1hIjz5VnyOENiIPwfA" target="_blank" rel="noopener noreferrer"
                    className="text-sky-600 hover:text-sky-500 dark:text-sky-400 dark:hover:text-sky-300 font-semibold flex items-center gap-1 underline">
                    Open <ExternalLink size={10} />
                  </a>
                </div>
              </div>
            </div>

            {/* Audit Inventory Sheet */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-indigo-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Audit Inventory Sheet</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Pulls SKU, quantity, date, and action rows for the Audit Inventory tab from the audit inventory Google Sheet.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Audit Inventory tab", "Inventory audit review", "Action filtering"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Audit Inventory Sheet:</span>
                  <a href={AUDIT_INVENTORY_SHEET_URL} target="_blank" rel="noopener noreferrer"
                    className="text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300 font-semibold flex items-center gap-1 underline">
                    Open <ExternalLink size={10} />
                  </a>
                </div>
              </div>
            </div>
            {/* OOS / ShipStation Sheet */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-amber-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">OOS Overview + All OOS Items</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Reads the ShipStation summary dashboard and All OOS Items sheet used by the OOS Overview and All OOS Items tabs.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["OOS Overview", "All OOS Items", "ShipStation metrics"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">OOS Sheet:</span>
                  <a href="https://docs.google.com/spreadsheets/d/1N_CeWo0U5Vf3ulbo2fAzvfGYRIuu5mhgPKenSmdAybM/edit?gid=2047532968#gid=2047532968" target="_blank" rel="noopener noreferrer"
                    className="text-amber-600 hover:text-amber-500 dark:text-amber-400 dark:hover:text-amber-300 font-semibold flex items-center gap-1 underline">
                    Open <ExternalLink size={10} />
                  </a>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Auth:</span>
                  <span className="text-dark-text2 font-semibold text-right">Service Account</span>
                </div>
              </div>
            </div>

            {/* Listing Shopify Admin API */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-violet-500/10 flex items-center justify-center">
                    <ShoppingBag size={15} className="text-violet-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Shopify Admin API</h4>
                    <p className="text-[9px] text-dark-text3">Listing Manager commerce data</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Fetches products, variants, inventory levels, and pricing across all stores for the Listing tab overview and vendor sync.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Listing", "Vendor Sync", "Sync Shopify"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">API version:</span>
                  <span className="text-dark-text2 font-semibold text-right">2024-04</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Stores:</span>
                  <span className="text-dark-text2 font-semibold text-right">TDO, WDO, KOS, IM</span>
                </div>
              </div>
            </div>

            {/* Listing Product Data Sheet */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-emerald-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Listing product data import</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Reads product spreadsheet data for listing sync, inventory reconciliation, and vendor catalog imports.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Listing overview", "Product sync", "Inventory data", "Catalog import"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Overview Sheet:</span>
                  <a href="https://docs.google.com/spreadsheets/d/1hUwcTNMGtAcD1dydFPpq7U5agMCP3Xi0scD8b_s-udw/edit?gid=0#gid=0" target="_blank" rel="noopener noreferrer"
                    className="text-emerald-600 hover:text-emerald-500 dark:text-emerald-400 dark:hover:text-emerald-300 font-semibold flex items-center gap-1 underline">
                    Open <ExternalLink size={10} />
                  </a>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Auth:</span>
                  <span className="text-dark-text2 font-semibold text-right">Service Account</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Scope:</span>
                  <span className="text-dark-text2 font-semibold text-right">Product catalog</span>
                </div>
              </div>
            </div>

            {/* Listing Google Analytics 4 */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-teal-500/10 flex items-center justify-center">
                    <BarChart2 size={15} className="text-teal-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Analytics 4</h4>
                    <p className="text-[9px] text-dark-text3">Listing analytics data</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Provides traffic, sessions, product pageviews, and revenue data for Listing catalog performance analysis.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Listing analytics", "Catalog insights", "AI Audit scoring"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Default property:</span>
                  <span className="text-dark-text2 font-semibold text-right">348087917</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Metric windows:</span>
                  <span className="text-dark-text2 font-semibold text-right">7 / 14 / 30 / 60 / 90 days</span>
                </div>
              </div>
            </div>

            {/* Redis Cache */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                    <Database size={15} className="text-indigo-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Redis Cache</h4>
                    <p className="text-[9px] text-dark-text3">Performance caching</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Caches parsed vendor inventory check details for 15 minutes to reduce Google Sheets API bandwidth and ensure sub-second page loads.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Caching vendor list data"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Cache Key:</span>
                  <span className="text-dark-text2 font-semibold text-right">vendor_list_v2</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Cache TTL:</span>
                  <span className="text-dark-text2 font-semibold text-right">15 minutes (900s)</span>
                </div>
              </div>
            </div>

          </div>
        </div>
      )}
      {enlargedImg && (
        <>
          <PageOverlay><div className="fixed inset-0 z-40 bg-black/80 backdrop-blur-sm" onClick={() => setEnlargedImg(null)} /></PageOverlay>
          <PageOverlay><div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setEnlargedImg(null)}>
            <div className="relative max-w-lg max-h-[80vh] rounded-2xl overflow-hidden border border-dark-border shadow-2xl" onClick={e => e.stopPropagation()}>
              <img src={enlargedImg} alt="Enlarged" className="max-w-full max-h-[80vh] object-contain" />
              <button onClick={() => setEnlargedImg(null)}
                className="absolute top-2 right-2 bg-black/60 text-white rounded-full w-7 h-7 flex items-center justify-center hover:bg-black/80">
                <X size={14} />
              </button>
            </div>
          </div></PageOverlay>
        </>
      )}
    </div>
</TableControlsWorkspace>
</PageLoadingBoundary>
  );
}


