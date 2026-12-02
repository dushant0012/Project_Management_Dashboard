import { ColumnVisibilityMenu } from "../table/ColumnVisibilityMenu";
import { OrdersFilters, OrdersActions, OrdersToolbar, OrdersToolbarContext } from "../orders/OrdersToolbar";

import React, { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import { CustomDropdown } from "../ui/CustomDropdown";
import { FilterToolbar } from "./Filters";

interface CustomFilterToolbarProps {
  headers: string[];
  filterOptions: Record<string, string[]>;
  visibleColumns: Record<string, boolean>;
  onToggleColumn: (column: string) => void;
  onResetColumns: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  columnFilters: Record<string, string>;
  onColumnFilterChange: (column: string, value: string) => void;
  onClearAll: () => void;
  totalCount: number;
  onExportCsv?: (columns: string[]) => void;
  showSearch: boolean;
  showFilters: boolean;
  showColumns: boolean;
  filterColumns?: string[];
  onToggleFilterColumn?: (column: string) => void;
  onResetFilterColumns?: () => void;
  onMoveColumn?: (from: string, to: string) => void;
  trailingActions?: ReactNode;
}

export const CustomFilterToolbar: React.FC<CustomFilterToolbarProps> = ({
  headers,
  filterOptions,
  visibleColumns,
  onToggleColumn,
  onResetColumns,
  search,
  onSearchChange,
  columnFilters,
  onColumnFilterChange,
  onClearAll,
  totalCount,
  onExportCsv,
  showSearch,
  showFilters,
  showColumns,
  filterColumns,
  onToggleFilterColumn,
  onResetFilterColumns,
  onMoveColumn,
  trailingActions,
}) => {
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [exportColumns, setExportColumns] = useState<Record<string, boolean>>({});
  const productLayout = React.useContext(OrdersToolbarContext)?.productLayout;
  const menusRef = useRef<HTMLDivElement>(null);
  const activeHeaders = headers.filter(header => visibleColumns[header] !== false);
  const hasActiveFilters = Boolean(search.trim()) || Object.values(columnFilters).some(Boolean);
  const selectedExportColumns = headers.filter(header => exportColumns[header] !== false);
  const filterHeaders = useMemo(
    () => activeHeaders.filter(header => Object.prototype.hasOwnProperty.call(filterOptions, header) && (!filterColumns || filterColumns.includes(header))),
    [activeHeaders, filterColumns, filterOptions],
  );

  useEffect(() => {
    setExportColumns(previous => Object.fromEntries(headers.map(header => [header, previous[header] ?? true])));
  }, [headers]);

  useEffect(() => {
    const closeMenus = (event: MouseEvent) => {
      if (!menusRef.current?.contains(event.target as Node)) {
        setFilterMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", closeMenus);
    return () => document.removeEventListener("mousedown", closeMenus);
  }, []);

  return (
    <div className="space-y-3">
      {(onExportCsv || trailingActions) && <OrdersToolbar><FilterToolbar
        columns={trailingActions}
        csvExport={onExportCsv ? {
          columns: headers.map(label => ({ key: label, label })), selectedColumns: selectedExportColumns,
          onSelectionChange: keys => setExportColumns(Object.fromEntries(headers.map(header => [header, keys.includes(header)]))),
          onExport: onExportCsv, disabled: !totalCount
        } : undefined}
      /></OrdersToolbar>}
      <OrdersActions><div ref={menusRef} className="flex w-full flex-wrap items-center gap-3">
        {showColumns && (
          <ColumnVisibilityMenu menu="custom-toolbar" columns={headers.map(key => ({ key, label: key }))} isVisible={key => visibleColumns[key] !== false} onToggle={onToggleColumn} onReset={onResetColumns} onShowAll={onResetColumns} onReorder={onMoveColumn} />
        )}

        {showFilters && filterColumns && onToggleFilterColumn && (
          <div className="relative">
            <button type="button" onClick={() => setFilterMenuOpen(open => !open)} className="btn-secondary inline-flex items-center gap-2"><SlidersHorizontal size={12} />Filters<ChevronDown size={12} className="text-dark-text3" /></button>
            {filterMenuOpen && <div className="absolute left-0 top-full z-[60] mt-1 w-64 rounded-lg border border-dark-border bg-dark-bg2 shadow-xl shadow-black/40"><div className="flex items-center justify-between border-b border-dark-border px-3 py-2"><div className="text-xs font-semibold text-dark-text2">Show filter fields</div>{onResetFilterColumns && <button type="button" onClick={onResetFilterColumns} className="text-[10px] font-semibold text-indigo-300 hover:text-indigo-200">Reset</button>}</div><div className="max-h-80 overflow-y-auto py-1">{headers.map(header => <label key={header} className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs text-dark-text2 hover:bg-dark-bg3/70"><input type="checkbox" checked={filterColumns.includes(header)} onChange={() => onToggleFilterColumn(header)} className="h-3.5 w-3.5 accent-indigo-500" /><span className="min-w-0 flex-1 truncate">{header}</span></label>)}</div></div>}
          </div>
        )}

      </div></OrdersActions>

      <OrdersFilters><div className="flex w-full items-start justify-between gap-3">
        {(showSearch || showFilters) ? (
          <div className={productLayout ? "orders-filter-row flex min-w-0 flex-1 flex-wrap items-center gap-2" : "grid min-w-0 flex-1 grid-cols-2 items-center gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"}>
            {showSearch && (
              <div className="relative min-w-0">
                <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input value={search} onChange={event => onSearchChange(event.target.value)} placeholder="Search table data..." className="input-field h-9 w-full pl-7" />
              </div>
            )}
            {showFilters && filterHeaders.map(header => {
              const selected = columnFilters[header] || "";
              return <CustomDropdown
                key={header}
                value={selected}
                onChange={value => onColumnFilterChange(header, value)}
                options={[{ value: "", label: `All ${header}` }, ...filterOptions[header].map(option => ({ value: option, label: option }))]}
                className="min-w-0 [&>div:first-child]:h-9 [&>div:first-child]:px-3 [&>div:first-child]:text-[10px]"
                searchable={filterOptions[header].length > 8}
                searchPlaceholder={`Search ${header}...`}
              />;
            })}
            {hasActiveFilters && (
              <button type="button" onClick={onClearAll} data-clear-filters title="Clear active filters" className="inline-flex h-9 items-center justify-center gap-1.5 justify-self-start whitespace-nowrap rounded-lg border border-rose-200 bg-rose-50 px-3 text-[11px] font-semibold text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/15">
                <X size={13} aria-hidden="true" /> Clear all
              </button>
            )}
          </div>
        ) : <div className="flex-1" />}
        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1 text-[10px] font-semibold text-dark-text3">{totalCount.toLocaleString()} items</span>
        </div>
      </div></OrdersFilters>
    </div>
  );
};
