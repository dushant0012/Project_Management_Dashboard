import { ColumnVisibilityMenu } from "./table/ColumnVisibilityMenu";

import ColorableTable from "./table/ColorableTable";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import BodySkeleton from "./loading/BodySkeleton";
import { useState, useMemo, useEffect, type ReactNode } from "react";
import { useGetVendorListQuery, useSyncVendorListMutation } from "../store/merchandisingApi";
import { loadUserColumns, saveUserColumns } from "../lib/columnPrefs";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { AlertTriangle, Search, X, RefreshCw, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { api } from "../lib/api";
import { AddColumnHeader, DeletableColumnHeader } from "./InlineSheetColumnControls";

/**
 * Vendor List table tab (embedded)
 * -------------------------------------------------------------------------
 * Extracted 1:1 from VendorListPage so the exact same table, filter chips,
 * search, vendor dropdown, sorting and column visibility behaviour can be
 * rendered inside the Product Errors page tabs. Data comes from the same
 * useGetVendorListQuery endpoint, so filters work identically.
 */

interface VendorColumnConfig {
  key: string;
  label: string;
  colIndex?: number;
  alwaysVisible?: boolean;
  dynamic?: boolean;
}

const VENDOR_COLUMNS: VendorColumnConfig[] = [
  { key: "designer", label: "Designer", colIndex: 8 },
  // Disabled per request: keep the Sold (30d) column code available, but do not render it.
  // { key: "sold_30d", label: "Sold (30d)" },
  { key: "current_date", label: "Current Date", colIndex: 9 },
  { key: "last_checked_1", label: "Last Checked SKU", colIndex: 10 },
  { key: "days_since_1", label: "Days Ago (SKU)", colIndex: 11 },
  { key: "last_checked_2", label: "Last Checked Inventory 1", colIndex: 12 },
  { key: "days_since_2", label: "Days Ago (Inv 1)", colIndex: 13 },
  { key: "total_inv", label: "Total Inv", colIndex: 14 },
  { key: "last_checked_3", label: "Last Checked Inventory 2", colIndex: 15 },
  { key: "days_since_3", label: "Days Ago (Inv 2)", colIndex: 16 },
];

const VENDOR_MAPPED_COLUMN_INDEXES = new Set(
  VENDOR_COLUMNS
    .map(col => col.colIndex)
    .filter((colIndex): colIndex is number => Number.isFinite(colIndex))
);
const VENDOR_FILTER_KEYS = new Set(["all", "stale30", "zero_inv"]);

function dashboardHeaderLabel(label: string) {
  return String(label || "").trim().toUpperCase();
}

/** Days-ago urgency color: 7+ = red, 3-6 = orange, 0-2 = green */
function daysAgoClass(days: number | null | undefined): string {
  const n = Number(days);
  if (!Number.isFinite(n)) return "text-dark-text2";
  if (n >= 7) return "text-red-600 font-semibold";
  if (n >= 3) return "text-orange-400 font-medium";
  return "text-emerald-400 font-medium";
}

export default function VendorListTab({ auth }: { auth?: { canEdit?: (section: string) => boolean } }) {
  const [forceRefreshKey, setForceRefreshKey] = useState(0);
  const { data, isLoading, isError, error, refetch } = useGetVendorListQuery(forceRefreshKey ? { force: true } : undefined);
  const [syncVendorList, { isLoading: isSyncing }] = useSyncVendorListMutation();
  const sheetApi = api.templateSheet.forSheet("listing_vendor_list");
  const canEditColumns = Boolean(auth?.canEdit?.("product_errors"));
  const [deletingColumnIndex, setDeletingColumnIndex] = useState<number | null>(null);
  const [columnError, setColumnError] = useState("");
  const [savingSheetCell, setSavingSheetCell] = useState<string | null>(null);

  const handleSyncNow = async () => {
    try {
      await syncVendorList().unwrap();
      setForceRefreshKey(Date.now());
      refetch();
    } catch (err) {
      console.error("Vendor list sync error:", err);
    }
  };
  const [filter, setFilter] = useUserPreferenceState("vendorList.filter", "all");
  const [search, setSearch] = useUserPreferenceState("vendorList.search", "");
  const [selectedVendor, setSelectedVendor] = useUserPreferenceState("vendorList.vendor", "all");
  const [sortField, setSortField] = useUserPreferenceState<string>("vendorList.sortField", "designer");
  const [sortDir, setSortDir] = useUserPreferenceState<"asc" | "desc">("vendorList.sortDir", "asc");
  const [visibleColumns, setVisibleColumns] = useState<string[]>(() => {
    const keys = VENDOR_COLUMNS.map(c => c.key);
    const saved = loadUserColumns<string[]>("vendorList.visibleColumns", keys);
    return saved && Array.isArray(saved)
      ? saved.filter(key => keys.includes(key))
      : keys;
  });

  useEffect(() => {
    saveUserColumns("vendorList.visibleColumns", visibleColumns);
  }, [visibleColumns]);
  useEffect(() => {
    if (!VENDOR_FILTER_KEYS.has(filter)) {
      setFilter("all");
    }
  }, [filter, setFilter]);
  const [colDropdownOpen, setColDropdownOpen] = useState(false);

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir("asc");
    }
  };

  const addColumn = async (name: string) => {
    setColumnError("");
    await sheetApi.addColumn({ name });
    setForceRefreshKey(Date.now());
    refetch();
  };

  const deleteColumn = async (col: VendorColumnConfig) => {
    if (!canEditColumns || col.colIndex == null || deletingColumnIndex !== null) return;
    const confirmed = window.confirm(`Delete column "${col.label}" from Vendor List sheet?`);
    if (!confirmed) return;

    setDeletingColumnIndex(col.colIndex);
    setColumnError("");
    try {
      await sheetApi.deleteColumn(col.colIndex);
      setVisibleColumns(prev => prev.filter(key => key !== col.key));
      setForceRefreshKey(Date.now());
      refetch();
    } catch (err: any) {
      setColumnError(err?.message || "Failed to delete column.");
    } finally {
      setDeletingColumnIndex(null);
    }
  };

  const saveSheetCell = async (sheetRow: number, colIndex: number, value: string) => {
    const key = `${sheetRow}:${colIndex}`;
    if (savingSheetCell === key) return;

    setSavingSheetCell(key);
    setColumnError("");
    try {
      await sheetApi.updateCell({ sheet_row: sheetRow, col_index: colIndex, value });
      setForceRefreshKey(Date.now());
      refetch();
    } catch (err: any) {
      setColumnError(err?.message || "Failed to save cell.");
    } finally {
      setSavingSheetCell(null);
    }
  };

  const SortableHeader = ({ col, children }: { col: VendorColumnConfig; children?: ReactNode }) => {
    const canDelete = Boolean(canEditColumns && col.dynamic && col.colIndex != null);
    const isDeleting = deletingColumnIndex === col.colIndex;
    return (
      <DeletableColumnHeader
        column={col}
        label={col.label}
        canDelete={canDelete}
        isDeleting={isDeleting}
        deleteDisabled={deletingColumnIndex !== null}
        onDelete={deleteColumn}
        onClick={() => handleSort(col.key)}
        className="px-3 py-2 text-left whitespace-nowrap cursor-pointer select-none group"
      >
        <span className={`flex items-center gap-1 transition-colors ${sortField === col.key ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
          {children ?? col.label}
          {sortField === col.key ? (
            sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
          ) : (
            <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
          )}
        </span>
      </DeletableColumnHeader>
    );
  };

  const rows = data?.rows ?? [];
  const summary = data?.summary ?? {};
  const sheetColumnLabelsByIndex = useMemo(() => {
    const map = new Map<number, string>();
    const sheetColumns = Array.isArray(data?.sheet_columns) ? data.sheet_columns : [];
    for (const col of sheetColumns) {
      const colIndex = Number(col?.col_index);
      const label = String(col?.name || "").trim();
      if (Number.isFinite(colIndex) && label) {
        map.set(colIndex, label);
      }
    }
    return map;
  }, [data?.sheet_columns]);
  const vendorColumns = useMemo<VendorColumnConfig[]>(
    () => VENDOR_COLUMNS.map(col => {
      const sheetLabel = col.colIndex == null ? "" : sheetColumnLabelsByIndex.get(col.colIndex);
      return {
        ...col,
        label: dashboardHeaderLabel(sheetLabel || col.label),
      };
    }),
    [sheetColumnLabelsByIndex],
  );
  const columnLabelByKey = useMemo(() => {
    return vendorColumns.reduce<Record<string, string>>((acc, col) => {
      acc[col.key] = col.label;
      return acc;
    }, {});
  }, [vendorColumns]);
  const extraSheetColumns = useMemo<VendorColumnConfig[]>(() => {
    const sheetColumns = Array.isArray(data?.sheet_columns) ? data.sheet_columns : [];
    return sheetColumns
      .filter((col: any) => {
        const colIndex = Number(col?.col_index);
        return colIndex >= 17 && !VENDOR_MAPPED_COLUMN_INDEXES.has(colIndex);
      })
      .map((col: any) => ({
        key: `__sheet_col_${Number(col.col_index)}`,
        label: dashboardHeaderLabel(String(col.name || col.letter || `Column ${Number(col.col_index) + 1}`)),
        colIndex: Number(col.col_index),
        dynamic: true,
      }));
  }, [data?.sheet_columns]);
  const allColumns = useMemo(
    () => [...vendorColumns, ...extraSheetColumns],
    [vendorColumns, extraSheetColumns],
  );

  useEffect(() => {
    setVisibleColumns(prev => {
      const validKeys = new Set(allColumns.map(c => c.key));
      const next = prev.filter(key => validKeys.has(key));
      for (const col of extraSheetColumns) {
        if (!next.includes(col.key)) next.push(col.key);
      }
      return next.length === prev.length && next.every((key, index) => key === prev[index]) ? prev : next;
    });
  }, [allColumns, extraSheetColumns]);

  const errorMessage =
    isError && error && typeof error === "object" && "data" in error
      ? String((error as any).data?.detail || "Vendor List data failed to load.")
      : "Vendor List data failed to load.";

  const vendorOptions = useMemo(() => {
    return Array.from<string>(
      new Set(
        rows
          .map((r: any) => String(r.designer ?? "").trim())
          .filter(Boolean)
      )
    ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  }, [rows]);

  const filtered = useMemo(() => {
    let r = [...rows];
    if (filter === "stale30") r = r.filter((x: any) => x.days_since_1 >= 30 || x.days_since_2 >= 30 || x.days_since_3 >= 30);
    else if (filter === "zero_inv") r = r.filter((x: any) => x.total_inv === 0);

    if (selectedVendor !== "all") {
      r = r.filter((x: any) => x.designer === selectedVendor);
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      r = r.filter((x: any) =>
        x.designer?.toLowerCase().includes(q)
      );
    }

    if (sortField) {
      r.sort((a: any, b: any) => {
        const valA = a[sortField];
        const valB = b[sortField];

        // Check if both are null/undefined or empty
        const isNilA = valA === undefined || valA === null || valA === "";
        const isNilB = valB === undefined || valB === null || valB === "";

        if (isNilA && isNilB) return 0;
        if (isNilA) return 1; // Put nil values at the end
        if (isNilB) return -1;

        // If sorting numeric columns
        const isNum = typeof valA === "number" || typeof valB === "number" ||
                      (!isNaN(Number(valA)) && !isNaN(Number(valB)));

        if (isNum) {
          const numA = Number(valA);
          const numB = Number(valB);
          return sortDir === "asc" ? numA - numB : numB - numA;
        }

        // Default to localeCompare for string
        const strA = String(valA);
        const strB = String(valB);
        return sortDir === "asc"
          ? strA.localeCompare(strB, undefined, { numeric: true, sensitivity: 'base' })
          : strB.localeCompare(strA, undefined, { numeric: true, sensitivity: 'base' });
      });
    }

    return r;
  }, [rows, filter, selectedVendor, search, sortField, sortDir]);

  const chips = [
    { key: "all", label: "All", count: rows.length },
    { key: "stale30", label: "Stale >30d", count: summary.stale_over_30 ?? 0 },
    { key: "zero_inv", label: "Zero Inv", count: summary.zero_inventory ?? 0 },
  ] satisfies { key: string; label: string; count: number }[];

  if (isLoading) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Vendor List" kind="table" labels={VENDOR_COLUMNS.filter(column => visibleColumns.includes(column.key)).map(column => column.label)} rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Vendor List" kind="table" labels={VENDOR_COLUMNS.filter(column => visibleColumns.includes(column.key)).map(column => column.label)} rows={4} />
    )}>{(
    <div className="space-y-6">
      {isError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-red-300" />
          <div>
            <div className="font-semibold text-red-100">Vendor List connection failed</div>
            <div className="mt-0.5 text-red-200/80">{errorMessage}</div>
          </div>
        </div>
      )}

      {/* Filter chips + Columns toggle (same behaviour as the original page) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {chips.map((c) => (
            <button
              key={c.key}
              onClick={() => setFilter(c.key)}
              className={`text-[10px] px-2.5 py-1 rounded-lg border transition-colors whitespace-nowrap ${
                filter === c.key
                  ? "bg-indigo-500/10 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200 border-indigo-500/30"
                  : "bg-dark-bg2 text-dark-text3 border-dark-border hover:border-dark-border2 hover:text-dark-text2"
              }`}
            >
              {c.label} <span className="ml-1 opacity-60">({c.count})</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSyncNow}
            disabled={isSyncing}
            className="text-xs flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium shadow-sm transition-colors focus:outline-none disabled:opacity-50"
            title="Force refresh vendor list sheet data"
           aria-busy={isSyncing}>
            <RefreshCw size={11} className={``} />
            <span>{isSyncing ? "Syncing..." : "Sync Data"}</span>
          </button>

          <ColumnVisibilityMenu menu="vendor-list-tab" columns={allColumns.map(col => ({ ...col, locked: col.alwaysVisible }))} isVisible={key => visibleColumns.includes(key)} onToggle={key => setVisibleColumns(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key])} onShowAll={() => setVisibleColumns(allColumns.map(col => col.key))} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search designer..."
            className="bg-dark-bg2 border border-dark-border text-dark-text2 text-xs rounded-lg pl-7 pr-8 py-1.5 w-64 focus:outline-none focus:border-indigo-500/50"
          />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3 hover:text-dark-text2">
              <X size={11} />
            </button>
          )}
        </div>
        <select
          value={selectedVendor}
          onChange={(e) => setSelectedVendor(e.target.value)}
          className="bg-dark-bg2 border border-dark-border text-dark-text2 text-xs rounded-lg px-3 py-1.5 min-w-[220px] focus:outline-none focus:border-indigo-500/50"
        >
          <option value="all">All Vendors ({rows.length})</option>
          {vendorOptions.map((vendor) => (
            <option key={vendor} value={vendor}>{vendor}</option>
          ))}
        </select>
        {(selectedVendor !== "all" || search) && (
          <button
            onClick={() => {
              setSelectedVendor("all");
              setSearch("");
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-dark-border bg-dark-bg2 px-2.5 py-1.5 text-[10px] font-semibold text-dark-text3 hover:border-dark-border2 hover:text-dark-text2"
          >
            <X size={11} />
            Clear
          </button>
        )}
      </div>
      {columnError && (
        <div className="rounded-lg border border-red-500/20 bg-red-500/[0.04] px-3 py-2 text-xs text-red-300">
          {columnError}
        </div>
      )}

      <div className="overflow-auto h-[calc(100vh-330px)] min-h-[420px] rounded-xl border border-dark-border">
        <ColorableTable id="VendorListTab-1"><table className="w-full text-xs">
          <thead className="bg-dark-bg2 border-b border-dark-border text-dark-text3 uppercase tracking-wide sticky top-0 z-10">
            <tr>
              {visibleColumns.includes("designer") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("designer")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "designer" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.designer}
                    {sortField === "designer" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {/*
              Disabled per request: Sold (30d) column header.
              {visibleColumns.includes("sold_30d") && (
                <th className="px-3 py-2 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("sold_30d")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "sold_30d" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    Sold (30d)
                    {sortField === "sold_30d" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              */}
              {visibleColumns.includes("current_date") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("current_date")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "current_date" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.current_date}
                    {sortField === "current_date" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {visibleColumns.includes("last_checked_1") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("last_checked_1")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "last_checked_1" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.last_checked_1}
                    {sortField === "last_checked_1" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {visibleColumns.includes("days_since_1") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("days_since_1")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "days_since_1" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.days_since_1}
                    {sortField === "days_since_1" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {visibleColumns.includes("last_checked_2") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("last_checked_2")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "last_checked_2" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.last_checked_2}
                    {sortField === "last_checked_2" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {visibleColumns.includes("days_since_2") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("days_since_2")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "days_since_2" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.days_since_2}
                    {sortField === "days_since_2" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {visibleColumns.includes("total_inv") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("total_inv")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "total_inv" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.total_inv}
                    {sortField === "total_inv" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {visibleColumns.includes("last_checked_3") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("last_checked_3")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "last_checked_3" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.last_checked_3}
                    {sortField === "last_checked_3" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {visibleColumns.includes("days_since_3") && (
                <th className="px-2 py-2.5 text-left whitespace-nowrap cursor-pointer select-none group" onClick={() => handleSort("days_since_3")}>
                  <span className={`flex items-center gap-1 transition-colors ${sortField === "days_since_3" ? "text-indigo-400 font-bold" : "hover:text-dark-text2"}`}>
                    {columnLabelByKey.days_since_3}
                    {sortField === "days_since_3" ? (
                      sortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />
                    ) : (
                      <ArrowUpDown size={10} className="opacity-30 group-hover:opacity-60" />
                    )}
                  </span>
                </th>
              )}
              {extraSheetColumns.map(col => (
                visibleColumns.includes(col.key) ? <SortableHeader key={col.key} col={col} /> : null
              ))}
              <AddColumnHeader
                canEdit={canEditColumns}
                onAdd={addColumn}
                onError={setColumnError}
                onStart={() => setColumnError("")}
                thClassName="px-3 py-2 text-right whitespace-nowrap"
                inputClassName="w-40 rounded-md border border-dark-accent/70 bg-dark-bg2 px-2 py-1 text-[10px] font-semibold normal-case text-dark-text outline-none focus:border-indigo-400 disabled:opacity-60"
              />
            </tr>
          </thead>
          <tbody>
            {filtered.map((r: any, i: number) => (
              <tr key={i} className={`border-b border-dark-border/50 ${i % 2 === 0 ? "bg-dark-bg2" : "bg-dark-bg2/60"} hover:bg-dark-bg3/50 transition-colors h-10`}>
                {visibleColumns.includes("designer") && (
                  <td className="px-2 py-2 text-dark-text font-medium whitespace-nowrap">
                    {r.designer}
                  </td>
                )}
                {/*
                Disabled per request: Sold (30d) column cell.
                {visibleColumns.includes("sold_30d") && (
                  <td className="px-3 py-2 text-emerald-400 font-semibold tabular-nums whitespace-nowrap">
                    {(r.sold_30d ?? 0).toLocaleString()}
                  </td>
                )}
                */}
                {visibleColumns.includes("current_date") && <td className="px-2 py-2 text-dark-text3 whitespace-nowrap">{r.current_date}</td>}
                {visibleColumns.includes("last_checked_1") && <td className="px-2 py-2 text-dark-text3 whitespace-nowrap">{r.last_checked_1}</td>}
                {visibleColumns.includes("days_since_1") && (
                  <td className="px-2 py-2 whitespace-nowrap tabular-nums">
                    <span className={daysAgoClass(r.days_since_1)}>{r.days_since_1}d</span>
                  </td>
                )}
                {visibleColumns.includes("last_checked_2") && <td className="px-2 py-2 text-dark-text3 whitespace-nowrap">{r.last_checked_2}</td>}
                {visibleColumns.includes("days_since_2") && (
                  <td className="px-2 py-2 whitespace-nowrap tabular-nums">
                    <span className={daysAgoClass(r.days_since_2)}>{r.days_since_2}d</span>
                  </td>
                )}
                {visibleColumns.includes("total_inv") && <td className="px-2 py-2 text-dark-text2 tabular-nums">{r.total_inv.toLocaleString()}</td>}
                {visibleColumns.includes("last_checked_3") && <td className="px-2 py-2 text-dark-text3 whitespace-nowrap">{r.last_checked_3}</td>}
                {visibleColumns.includes("days_since_3") && (
                  <td className="px-2 py-2 whitespace-nowrap tabular-nums">
                    <span className={daysAgoClass(r.days_since_3)}>{r.days_since_3}d</span>
                  </td>
                )}
                {extraSheetColumns.map(col => (
                  visibleColumns.includes(col.key) ? (
                    <td key={`${i}-${col.key}`} className="px-2 py-2 text-dark-text2 align-top min-w-[150px]">
                      {(() => {
                        const sheetRow = Number(r.sheet_row);
                        const colIndex = Number(col.colIndex);
                        const value = String(r[col.key] || "");
                        const editKey = `${sheetRow}:${colIndex}`;
                        const isSaving = savingSheetCell === editKey;

                        return (
                          <div className="relative">
                            <input
                              key={`${editKey}:${value}`}
                              defaultValue={value}
                              disabled={!canEditColumns || !Number.isFinite(sheetRow) || !Number.isFinite(colIndex) || isSaving}
                              onBlur={(event) => {
                                const next = event.currentTarget.value;
                                if (next !== value) saveSheetCell(sheetRow, colIndex, next);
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
                            {isSaving && (
                              <RefreshCw size={11} className="absolute right-2 top-2 text-dark-accent" />
                            )}
                          </div>
                        );
                      })()}
                    </td>
                  ) : null
                ))}
                <td className="px-2 py-2" />
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={visibleColumns.length + 1} className="px-3 py-8 text-center text-dark-text3">No vendors match the current filter.</td>
              </tr>
            )}
          </tbody>
        </table></ColorableTable>
      </div>
    </div>
  )}</PageLoadingBoundary>;
}
