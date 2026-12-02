import { ColumnHeaderEmoji } from "../table/ColumnMoveGrip";
import { PanelTitle } from "../products/PanelTitle";
import { daysAgoISO, diffDays, todayISO } from "../../lib/dateRange";
import { downloadCsv, readTableCsv, type CsvColumn, type CsvData } from "../../lib/csvExport";
import { useAdjustableColumnCells } from "../table/AdjustableColumns";
import { Fragment, Children, cloneElement, isValidElement, type ReactElement, type HTMLAttributes, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { OrdersFilters, OrdersToolbar, OrdersToolbarContext } from "../orders/OrdersToolbar";
import { ArrowLeft, Check, ChevronDown, Columns3, GripVertical, Download, Palette, Pin, Plus, Minus, RefreshCw, Search, Settings2, Smile, Trash2, X } from "lucide-react";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import { Modal } from "../panel/Modal";
import { CustomDropdown } from "../ui/CustomDropdown";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { CustomDateRangePicker } from "../ui/CustomDateRangePicker";
export { CustomDateRangePicker as DateRangeCalendar } from "../ui/CustomDateRangePicker";
export { default as FilterDropdown } from "../products/ProductSelect";
// Public entry point for shared table controls; implementations retain their table contexts.
export { ColumnMoveGrip, ColumnHeaderPill, useColumnMoveSelection } from "../table/ColumnMoveGrip";
export { AdjustableColumnsProvider, AdjustableCol, useAdjustableColumnCells, changeColumnOrder, defaultColumnWidth, clampColumnWidth } from "../table/AdjustableColumns";
export { TableControlsWorkspace, useTableControlsTarget } from "../table/TableControlsWorkspace";
export { PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL, ProductTableSortButton, ProductTablePagination } from "../ProductTableChrome";

import { EmojiLibraryPicker } from "./EmojiLibraryPicker";
import { DraggableColorPicker } from "./DraggableColorPicker";
import { ColumnPill } from "../ColumnPill";
import { api } from "../../lib/api";

export type CsvExportButtonProps = {
  tableIds?: string[]; filename?: string; columns?: CsvColumn[];
  selectedColumns?: string[]; onSelectionChange?: (keys: string[]) => void; onReset?: () => void;
  onExport?: (keys: string[]) => void | Promise<void>; getData?: () => CsvData | Promise<CsvData>;
  open?: boolean; onOpenChange?: (open: boolean) => void; disabled?: boolean; busy?: boolean;
  extraControls?: ReactNode; description?: string;
};

/** Products-style CSV picker. Supply a loader for all rows, or table IDs for the currently rendered page. */
export function CsvExportButton({ tableIds = [], filename = "table-export.csv", columns, selectedColumns, onSelectionChange, onReset, onExport, getData, open, onOpenChange, disabled = false, busy = false, extraControls, description }: CsvExportButtonProps) {
  const [localOpen, setLocalOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<CsvData>({ columns: [], rows: [] });
  const [localSelection, setLocalSelection] = useState<string[]>([]);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const anchorRef = useRef<HTMLButtonElement>(null);
  const shown = open ?? localOpen;
  const options = columns ?? snapshot.columns;
  const selected = selectedColumns ?? localSelection;
  const pending = busy || downloading;
  const setOpen = (value: boolean) => { setLocalOpen(value); onOpenChange?.(value); };
  const select = (keys: string[]) => { setLocalSelection(keys); onSelectionChange?.(keys); };
  const toggleOpen = async () => {
    if (shown) { setOpen(false); return; }
    setError("");
    if (!columns) {
      try { const data = getData ? await getData() : readTableCsv(tableIds); setSnapshot(data); setLocalSelection(data.columns.map(column => column.key)); }
      catch (reason) { setSnapshot({ columns: [], rows: [] }); setLocalSelection([]); setError(reason instanceof Error ? reason.message : "Could not read table data"); }
    } else if (selectedColumns === undefined) setLocalSelection(columns.map(column => column.key));
    setOpen(true);
  };
  const exportCsv = async () => {
    if (pending || !selected.length) return;
    setDownloading(true); setError("");
    try {
      if (onExport) await onExport(selected);
      else {
        const data = getData ? await getData() : snapshot;
        const indexes = data.columns.map((column, index) => selected.includes(column.key) ? index : -1).filter(index => index >= 0);
        downloadCsv(filename, indexes.map(index => data.columns[index].label), data.rows.map(row => indexes.map(index => row[index])));
      }
      setOpen(false);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "CSV export failed"); }
    finally { setDownloading(false); }
  };
  return <div className="export-csv-menu inline-flex">
    <button ref={anchorRef} type="button" disabled={disabled || pending} aria-haspopup="dialog" aria-expanded={shown} onClick={() => void toggleOpen()} className="btn-secondary inline-flex items-center gap-2 disabled:opacity-40"><Download size={12} />Export CSV<ChevronDown size={12} /></button>
    {shown && !disabled && <AnchoredPopover anchorRef={anchorRef} width={320} onClose={() => !pending && setOpen(false)} className="export-csv-menu overflow-hidden rounded-lg border border-dark-border bg-dark-bg2 text-dark-text shadow-xl">
      <section role="dialog" aria-label="Export CSV">
        <div className="border-b border-dark-border px-3 py-2.5"><div className="text-xs font-semibold">Export CSV</div><p className="mt-1 text-[10px] text-dark-text3">{description || (onExport || getData ? "Choose the columns to include in your export." : `Exports the ${snapshot.rows.length} rows on the current table page.`)}</p>{extraControls}</div>
        <div className="flex items-center justify-between border-b border-dark-border px-3 py-2"><span className="text-xs font-semibold">Select columns</span><button type="button" disabled={pending} onClick={() => onReset ? onReset() : select(options.map(column => column.key))} className="text-[10px] font-semibold text-indigo-500">Reset</button></div>
        <div className="grid max-h-72 grid-cols-2 gap-x-2 overflow-y-auto px-3 py-2">{options.map(column => <label key={column.key} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1.5 text-[11px] hover:bg-dark-bg3"><span className="min-w-0 truncate" title={column.label}>{column.label}</span><input type="checkbox" role="switch" disabled={pending} className="tdo-switch ml-auto" checked={selected.includes(column.key)} onChange={() => select(selected.includes(column.key) ? selected.filter(key => key !== column.key) : [...selected, column.key])} /></label>)}{!options.length && <p className="col-span-2 py-3 text-xs text-dark-text3">No table columns available.</p>}</div>
        {error && <p role="alert" className="px-3 py-2 text-xs text-red-500">{error}</p>}
        <div className="flex items-center justify-between border-t border-dark-border px-3 py-2"><span className="text-[10px] text-dark-text3">{selected.length} columns selected</span><button type="button" className="btn-primary" disabled={pending || !selected.length} aria-busy={pending} onClick={() => void exportCsv()}><Download size={11} />{pending ? "Downloading..." : "Download"}</button></div>
      </section>
    </AnchoredPopover>}
  </div>;
}

export type PinnedColumnsDropdownProps = {
  tabs: { value: string; label: string }[];
  selectedTab: string;
  columns: { key: string; label: string }[];
  pinned: string[];
  disabled?: boolean;
  maxPinned?: number;
  tabLabel?: string;
  onTabChange: (tab: string) => void;
  onToggle: (key: string) => void;
  onClear: () => void;
};

/** Shared pin selector; callers supply the active tab's columns and persist its pin choices. */
export function PinnedColumnsDropdown({ columns, pinned, disabled = false, maxPinned = 2, onToggle, onClear }: PinnedColumnsDropdownProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <button ref={anchorRef} type="button" disabled={disabled} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(value => !value)} className="btn-secondary inline-flex h-8 items-center gap-1.5 disabled:opacity-40">
      <Pin size={12} /> Pinned <span className="text-[10px] text-dark-text3">{pinned.length}/{maxPinned}</span><ChevronDown size={11} />
    </button>
    {open && <AnchoredPopover anchorRef={anchorRef} width={220} onClose={close} className="rounded-lg border border-dark-border bg-dark-bg2 text-dark-text shadow-xl">
      <section role="dialog" aria-label="Pinned columns" className="p-3">
        <div className="mb-3 flex items-center justify-between"><span className="text-xs font-semibold">Pinned columns</span><button type="button" aria-label="Close pinned columns" onClick={close} className="rounded p-1 hover:bg-dark-bg3"><X size={12} /></button></div>
        <div className="my-2 flex items-center justify-between gap-2 text-[10px] text-dark-text3"><span>{pinned.length}/{maxPinned} pinned</span><button type="button" disabled={!pinned.length} onClick={onClear} className="shrink-0 text-indigo-500 disabled:opacity-40">Unpin all</button></div>
        <div className="max-h-64 space-y-1 overflow-y-auto">{columns.map(column => {
          const checked = pinned.includes(column.key);
          return <button type="button" key={column.key} aria-pressed={checked} disabled={disabled || (!checked && pinned.length >= maxPinned)} onClick={() => onToggle(column.key)} title={checked ? `Unpin ${column.label}` : `Pin ${column.label}`} className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${checked ? "bg-indigo-500/10 text-indigo-500" : "hover:bg-dark-bg3"} ${!checked && pinned.length >= maxPinned ? "opacity-40" : "cursor-pointer"}`}>
            <span className="flex-1">{column.label}</span>{checked && <Pin size={11} />}
          </button>;
        })}</div>
      </section>
    </AnchoredPopover>}
  </>;
}

export function useTableColumnPins(preferenceKey: string, tableId: string, columns: PinnedColumnsDropdownProps["columns"], { initialPins, defaultPinned = [], enabled = true }: { initialPins?: () => Record<string, string[]>; defaultPinned?: readonly string[]; enabled?: boolean } = {}) {
  const [saved, setSaved] = useUserPreferenceState<Record<string, string[]>>(preferenceKey, initialPins ?? {}, enabled);
  const keys = columns.map(column => column.key);
  const pinned = (saved[tableId] ?? defaultPinned).filter(key => keys.includes(key)).slice(0, 2);
  return {
    order: [...pinned, ...keys.filter(key => !pinned.includes(key))],
    rowProps: { columnKeys: keys, order: keys, pinned },
    menuProps: {
      tabs: [{ value: tableId, label: tableId }],
      selectedTab: tableId,
      columns,
      pinned,
      onTabChange: () => {},
      onToggle: (key: string) => setSaved(previous => {
        const current = previous[tableId] ?? defaultPinned;
        const visible = current.filter(item => keys.includes(item));
        const next = current.includes(key) ? current.filter(item => item !== key) : [...visible, key].slice(0, 2);
        return { ...previous, [tableId]: next };
      }),
      onClear: () => setSaved(previous => ({ ...previous, [tableId]: [] })),
    },
  };
}

/** Reorder native table cells and freeze up to two columns; leave extension cells in place. */
export function PinnedTableRow({ children, columnKeys, order, pinned, visibleKeys = columnKeys, leadingKeys = [], appearance = {}, ...props }: HTMLAttributes<HTMLTableRowElement> & {
  columnKeys: string[]; order: string[]; pinned: string[]; visibleKeys?: string[]; leadingKeys?: string[]; appearance?: ColumnOverrides;
}) {
  const decorateCell = useAdjustableColumnCells();
  const flatten = (nodes: ReactNode): ReactNode[] => Children.toArray(nodes).flatMap(node => isValidElement<{ children?: ReactNode }>(node) && node.type === Fragment ? flatten(node.props.children) : [node]);
  const cells = flatten(children);
  const availableKeys = columnKeys.filter(key => visibleKeys.includes(key));
  const activePins = [...new Set(pinned)].filter(key => availableKeys.includes(key)).slice(0, 2);
  const leading = leadingKeys.filter(key => availableKeys.includes(key) && !activePins.includes(key));
  const keys = [...new Set([...leading, ...activePins, ...order.filter(key => availableKeys.includes(key)), ...availableKeys])];
  const rowRef = useRef<HTMLTableRowElement>(null);
  const [offsets, setOffsets] = useState<number[]>([]);
  useEffect(() => {
    const row = rowRef.current;
    if (!row || !activePins.length || leading.length + activePins.length < 2) return;
    const cells = Array.from(row.cells).slice(0, leading.length + activePins.length - 1);
    const measure = () => {
      const widths = cells.map(cell => cell.offsetWidth);
      setOffsets(activePins.map((_, index) => widths.slice(0, leading.length + index).reduce((sum, width) => sum + width, 0)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    cells.forEach(cell => observer.observe(cell));
    return () => observer.disconnect();
  }, [activePins.join("|"), leading.join("|"), columnKeys.join("|")]);
  return <tr {...props} ref={rowRef}>{keys.map(key => {
    const node = cells[columnKeys.indexOf(key)];
    if (!isValidElement(node)) return node;
    const cell = node as ReactElement<any>;
    const pin = activePins.indexOf(key);
    const style = appearance[key];
    const value = cell.props.children;
    const content = cell.type === "td" && (typeof value === "string" || typeof value === "number")
      ? <span data-cell-value>{value}</span> : value;
    return decorateCell(cloneElement(cell, {
      key,
      className: `${cell.props.className || ""} ${pin >= 0 ? `sticky !bg-dark-bg2 border-r border-dark-border ${cell.type === "th" ? "z-[70]" : "z-30"}` : ""}`,
      style: { ...cell.props.style, ...(style?.color ? { backgroundColor: `${style.color}25` } : {}), ...(pin >= 0 ? { position: "sticky", left: pin === 0 && !leading.length ? 0 : offsets[pin] || 0, zIndex: cell.type === "th" ? 70 - pin : 30, boxShadow: pin === activePins.length - 1 ? "-4px 0 0 0 rgb(var(--bg2)), 6px 0 8px -6px rgba(0,0,0,0.30)" : "-4px 0 0 0 rgb(var(--bg2))" } : {}) },
    }, cell.type === "th" && style?.emoji ? <span className="inline-flex items-center gap-1"><ColumnHeaderEmoji emoji={style.emoji} />{content}</span> : content), key, cell.type === "th");
  })}{cells.slice(columnKeys.length)}</tr>;
}

export type ColumnOverride = { emoji?: string; color?: string };
export type ColumnOverrides = Record<string, ColumnOverride>;

export type FiltersColumnsTab = {
  id: string;
  label: string;
  columns: string[];
  visibleColumns?: string[] | Record<string, boolean>;
  onToggleColumn?: (column: string) => void;
};

export type ManageExistingColumnsConfig = {
  destinations: { id: string; label: string }[];
  destinationId: string;
  columns: { key: string; label: string; description?: string; disabled?: boolean }[];
  addedColumns: string[];
  onDestinationChange: (id: string) => void;
  onToggle: (key: string, added: boolean) => void;
  onOpen?: () => void;
  description?: string;
};

/** Shared existing-column picker. Data ownership and persistence stay with each section. */
export function ManageExistingColumnsDialog({ config, disabled = false, onClose }: {
  config: ManageExistingColumnsConfig; disabled?: boolean; onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const columns = config.columns.filter(column => `${column.label} ${column.key} ${column.description || ""}`.toLowerCase().includes(query));
  const destination = config.destinations.find(item => item.id === config.destinationId)?.label || "selected table";
  return <Modal title="Manage existing columns" width={520} onClose={onClose}>
    <div className="space-y-4 p-5">
      <p className="text-xs leading-5 text-dark-text3">{config.description || "Choose a destination, then add or remove its existing columns."}</p>
      <div className="space-y-1.5"><div className="text-xs font-semibold">Destination tab</div><CustomDropdown ariaLabel="Destination tab" value={config.destinationId} onChange={config.onDestinationChange} disabled={disabled} options={config.destinations.map(item => ({ value: item.id, label: item.label }))} className="w-full" portal matchTriggerWidth /></div>
      <label className="relative block"><Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input autoFocus aria-label="Search existing columns" placeholder="Search columns..." className="input-field h-9 w-full pl-9" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <div className="overflow-hidden rounded-xl border border-dark-border">
        <div className="flex items-center justify-between border-b border-dark-border bg-dark-bg3 px-3 py-2 text-[10px] font-semibold text-dark-text3"><span>Available columns</span><span>{columns.filter(column => config.addedColumns.includes(column.key)).length} added</span></div>
        <div className="max-h-72 divide-y divide-dark-border overflow-y-auto">{columns.map(column => {
          const added = config.addedColumns.includes(column.key);
          return <div key={column.key} className="flex items-center gap-3 px-3 py-2.5"><div className="min-w-0 flex-1"><div className="truncate text-xs font-semibold" title={column.label}>{column.label}</div>{column.description && <div className="mt-0.5 text-[10px] text-dark-text3">{column.description}</div>}</div><button type="button" disabled={disabled || column.disabled} aria-label={`${added ? "Remove" : "Add"} ${column.label} ${added ? "from" : "to"} ${destination}`} onClick={() => config.onToggle(column.key, added)} className={`inline-flex h-7 min-w-20 items-center justify-center gap-1 rounded-md border px-2 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${added ? "border-rose-500/30 text-rose-500 hover:bg-rose-500/10" : "border-indigo-500/30 bg-indigo-500/10 text-indigo-500 hover:bg-indigo-500/20"}`}>{added ? <Minus size={11} /> : <Plus size={11} />}{added ? "Remove" : "Add"}</button></div>;
        })}{!columns.length && <div className="px-3 py-8 text-center text-xs text-dark-text3">No matching columns available for this tab.</div>}</div>
      </div>
      <div className="flex items-center justify-between gap-3"><span className="text-[10px] text-dark-text3">Changes save automatically for the selected tab.</span><button type="button" className="btn-primary" onClick={onClose}>Done</button></div>
    </div>
  </Modal>;
}

export type FiltersColumnsConfig = {
  columnLabel?: (column: string) => string;
  onColorColumn?: (column: string) => void;
  manageExistingColumns?: ManageExistingColumnsConfig | false;
  extraControls?: ReactNode;
  lockedColumns?: string[];
  canConfigureColumn?: (column: string) => boolean;
  canDeleteColumn?: (column: string) => boolean;
  columns: string[];
  visibleColumns: string[] | Record<string, boolean>;
  onToggleColumn: (column: string) => void;
  onShowAll?: () => void;
  onReset?: () => void;
  onDeleteColumn?: (column: string) => void;
  onConfigureColumn?: (column: string) => void;
  deletedColumns?: string[];
  onRestoreColumn?: (column: string) => void;
  onReorder?: (source: string, target: string) => void;
  columnOverrides?: ColumnOverrides;
  onUpdateOverride?: (column: string, patch: { emoji?: string | null; color?: string | null }) => void;
  onAddColumn?: () => void;
  canAddColumn?: boolean;
  disabled?: boolean;
  tabs?: FiltersColumnsTab[];
  activeTabId?: string;
  onTabChange?: (tabId: string) => void;
};

type DateRangeControl = {
  startDate: string;
  endDate: string;
  onChange: (startDate: string, endDate: string) => void;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  placeholder?: string;
  ariaLabel?: string;
  presetsInCalendar?: boolean;
  singleDate?: boolean;
  maxDate?: string;
  iconOnly?: boolean;
};

type PeriodControl = {
  value: number | null;
  options: readonly number[];
  onChange: (days: number) => void;
  disabled?: boolean;
  label?: string;
};

type SearchControl = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
};

export type FilterToolbarProps = {
  updatedAt?: string | number | Date | null;
  meta?: ReactNode;
  pinned?: ReactNode;
  columns?: ReactNode;
  period?: PeriodControl;
  presets?: readonly DatePresetAction[];
  dateRange?: DateRangeControl;
  actions?: ReactNode;
  exportAction?: ReactNode;
  csvExport?: CsvExportButtonProps;
  beforeRefresh?: ReactNode;
  refresh?: RefreshButtonProps;
};

export type FiltersProps = {
  title: ReactNode;
  description?: ReactNode;
  identityIcon?: ReactNode;
  meta?: ReactNode;
  notice?: ReactNode;
  updatedAt?: FilterToolbarProps["updatedAt"];
  pinned?: ReactNode;
  period?: PeriodControl;
  presets?: readonly DatePresetAction[];
  dateRange?: DateRangeControl;
  columns?: ReactNode;
  columnsMenu?: FiltersColumnsConfig;
  primaryActions?: ReactNode;
  onRefresh?: () => void | Promise<void>;
  refreshing?: boolean;
  refreshLabel?: string;
  refreshDisabled?: boolean;
  refreshIcon?: ReactNode;
  refreshBusyLabel?: string;
  refreshLast?: boolean;
  showRefreshLabel?: boolean;
  exportAction?: ReactNode;
  csvExport?: CsvExportButtonProps;
  onCustomize?: () => void | Promise<void>;
  customizing?: boolean;
  customizeLabel?: string;
  queryTarget?: HTMLElement | null;
  search?: SearchControl;
  filterControls?: ReactNode;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  queryActions?: ReactNode;
  className?: string;
};

/** Reusable dual-layer persistence hook for custom page column overrides (emojis & colors). */
export function useCustomPageColumnOverrides(pageId: string, initialOverrides?: ColumnOverrides) {
  const [columnOverrides, setColumnOverrides] = useState<ColumnOverrides>(() => {
    try {
      const local = localStorage.getItem(`custom-page:${pageId}:column-overrides`);
      if (local) {
        const parsed = JSON.parse(local);
        if (parsed && typeof parsed === "object") return { ...(initialOverrides || {}), ...parsed };
      }
    } catch {}
    return initialOverrides || {};
  });

  const updateColumnOverride = useCallback((column: string, patch: { emoji?: string | null; color?: string | null }) => {
    setColumnOverrides(prev => {
      const current = prev[column] || {};
      const nextItem = { ...current };
      if ("emoji" in patch) {
        if (patch.emoji) nextItem.emoji = patch.emoji;
        else delete nextItem.emoji;
      }
      if ("color" in patch) {
        if (patch.color) nextItem.color = patch.color;
        else delete nextItem.color;
      }
      const nextOverrides = { ...prev };
      if (Object.keys(nextItem).length > 0) nextOverrides[column] = nextItem;
      else delete nextOverrides[column];

      try {
        localStorage.setItem(`custom-page:${pageId}:column-overrides`, JSON.stringify(nextOverrides));
      } catch {}

      void api.customPages.getWorkspace(pageId).then(({ config }) => {
        void api.customPages.saveWorkspace(pageId, { ...config, column_overrides: nextOverrides });
      }).catch(() => {});

      return nextOverrides;
    });
  }, [pageId]);

  return { columnOverrides, updateColumnOverride, setColumnOverrides };
}

/** Centralized reusable columns dropdown menu with in-place emoji and draggable color pickers. */
export function FiltersColumnsDropdown({ config, className = "" }: { config: FiltersColumnsConfig; className?: string }) {
  const [open, setOpen] = useState(false);
  const [manageExistingOpen, setManageExistingOpen] = useState(false);
  const [columnSubView, setColumnSubView] = useState<{ column: string; mode: "emoji" | "color" } | null>(null);
  const [draggedColumn, setDraggedColumn] = useState("");
  const [internalTabId, setInternalTabId] = useState<string>(() => config.activeTabId || config.tabs?.[0]?.id || "");
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); setColumnSubView(null); }, []);
  useEffect(() => { if (config.disabled) { setOpen(false); setManageExistingOpen(false); } }, [config.disabled]);

  const activeTabId = config.activeTabId || internalTabId;
  const activeTabObj = config.tabs?.find(t => t.id === activeTabId) || config.tabs?.[0];
  const allColumns = activeTabObj ? activeTabObj.columns : (config.columns || []);
  const currentVisible = activeTabObj?.visibleColumns ?? config.visibleColumns;
  const currentToggle = activeTabObj?.onToggleColumn ?? config.onToggleColumn;

  const isShown = (col: string) => {
    if (Array.isArray(currentVisible)) return currentVisible.includes(col);
    if (currentVisible && typeof currentVisible === "object") return currentVisible[col] !== false;
    return true;
  };
  const visibleCount = allColumns.filter(isShown).length;
  const existingColumnsConfig: ManageExistingColumnsConfig = config.manageExistingColumns || {
    destinations: config.tabs?.length ? config.tabs.map(tab => ({ id: tab.id, label: tab.label })) : [{ id: "current", label: "Current table" }],
    destinationId: activeTabObj?.id || "current",
    columns: allColumns.map(column => ({ key: column, label: config.columnLabel?.(column) || column, disabled: config.lockedColumns?.includes(column) })),
    addedColumns: allColumns.filter(isShown),
    onDestinationChange: id => { setInternalTabId(id); config.onTabChange?.(id); },
    onToggle: column => currentToggle(column),
  };


  return (
    <div className={`relative z-[110] ${className}`}>
      <button
        ref={anchorRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={config.disabled}
        aria-label="Columns"
        title="Columns"
        onClick={() => {
          setOpen(prev => !prev);
          if (open) setColumnSubView(null);
        }}
        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-slate-700 shadow-sm transition-colors hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:opacity-50 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text2 dark:hover:bg-dark-bg3"
      >
        <Columns3 size={13} className="text-indigo-500" />
      </button>

      {open && (
        <AnchoredPopover anchorRef={anchorRef} width={310} align="end" onClose={close} className="overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-800 shadow-2xl dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text">
        <section role="dialog" aria-label="Visible columns">
          {columnSubView ? (
            <div className="p-3">
              <div className="mb-2.5 flex items-center justify-between border-b border-slate-100 pb-2 dark:border-dark-border">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setColumnSubView(null)}
                    className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[10px] font-bold text-slate-600 hover:bg-slate-100 dark:text-dark-text2 dark:hover:bg-dark-bg3"
                  >
                    <ArrowLeft size={12} />
                    <span>Back</span>
                  </button>
                  <div className="max-w-[170px] truncate pl-1 text-[11px] font-bold text-slate-800 dark:text-dark-text" title={columnSubView.column}>
                    {columnSubView.mode === "emoji" ? `Emoji · ${columnSubView.column}` : `Color · ${columnSubView.column}`}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setColumnSubView(null)}
                  className="rounded px-2 py-0.5 text-[10px] font-bold text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-500/10"
                >
                  Done
                </button>
              </div>

              <div className="mb-3 flex items-center justify-between rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-2 dark:border-indigo-500/30 dark:bg-indigo-500/15">
                <div className="min-w-0 pr-2">
                  <div className="text-[9px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                    Editing Column
                  </div>
                  <div className="truncate text-xs font-bold text-slate-900 dark:text-dark-text" title={columnSubView.column}>
                    "{columnSubView.column}"
                  </div>
                </div>
                {/* Live preview badge matching table cell/header appearance */}
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-bold text-slate-900 shadow-xs dark:text-dark-text"
                    style={{
                      backgroundColor: config.columnOverrides?.[columnSubView.column]?.color ? `${config.columnOverrides[columnSubView.column]?.color}45` : "rgba(99, 102, 241, 0.15)",
                      border: `1px solid ${config.columnOverrides?.[columnSubView.column]?.color ? `${config.columnOverrides[columnSubView.column]?.color}80` : "rgba(99, 102, 241, 0.3)"}`,
                    }}
                  >
                    {config.columnOverrides?.[columnSubView.column]?.emoji && (
                      <span className="text-xs leading-none select-none">
                        {config.columnOverrides[columnSubView.column]?.emoji}
                      </span>
                    )}
                    <span className="max-w-[80px] truncate">{columnSubView.column}</span>
                  </span>
                </div>
              </div>

              {columnSubView.mode === "emoji" && (
                <div>
                  <EmojiLibraryPicker
                    height={220}
                    onSelect={emoji => {
                      // Apply immediately in real time, but keep picker open so user can test or change
                      config.onUpdateOverride?.(columnSubView.column, { emoji });
                    }}
                  />
                  <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-dark-border">
                    {config.columnOverrides?.[columnSubView.column]?.emoji ? (
                      <button
                        type="button"
                        onClick={() => {
                          config.onUpdateOverride?.(columnSubView.column, { emoji: null });
                        }}
                        className="w-full rounded-md border border-slate-200 py-1.5 text-[10px] font-bold text-rose-500 hover:bg-rose-50 dark:border-dark-border dark:hover:bg-rose-500/10"
                      >
                        Clear emoji
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setColumnSubView(null)}
                      className="w-full rounded-md bg-indigo-600 py-1.5 text-[10px] font-bold text-white transition-colors hover:bg-indigo-700"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}

              {columnSubView.mode === "color" && (
                <div>
                  <DraggableColorPicker
                    value={config.columnOverrides?.[columnSubView.column]?.color || "#6366F1"}
                    onChange={color => {
                      // Apply immediately in real time, but keep picker open so user can drag freely
                      config.onUpdateOverride?.(columnSubView.column, { color });
                    }}
                  />
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-dark-border">
                    {config.columnOverrides?.[columnSubView.column]?.color ? (
                      <button
                        type="button"
                        onClick={() => {
                          config.onUpdateOverride?.(columnSubView.column, { color: null });
                        }}
                        className="w-full rounded-md border border-slate-200 py-1.5 text-[10px] font-bold text-rose-500 hover:bg-rose-50 dark:border-dark-border dark:hover:bg-rose-500/10"
                      >
                        Clear color
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setColumnSubView(null)}
                      className="w-full rounded-md bg-indigo-600 py-1.5 text-[10px] font-bold text-white transition-colors hover:bg-indigo-700"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              {config.tabs && config.tabs.length > 1 && (
                <div className="flex items-center gap-1 border-b border-slate-200 bg-slate-50/80 p-1.5 dark:border-dark-border dark:bg-dark-bg3/60">
                  {config.tabs.map(tab => {
                    const isSelected = (activeTabObj?.id || "") === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setInternalTabId(tab.id);
                          config.onTabChange?.(tab.id);
                        }}
                        className={`flex-1 rounded-md px-2.5 py-1 text-center text-[10px] font-bold transition-all ${
                          isSelected
                            ? "bg-white text-indigo-600 shadow-sm dark:bg-dark-bg2 dark:text-indigo-400"
                            : "text-slate-500 hover:text-slate-800 dark:text-dark-text3 dark:hover:text-dark-text"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-3 py-2.5 dark:border-dark-border">
                <div>
                  <div className="text-[11px] font-bold text-slate-800 dark:text-dark-text">Visible columns</div>
                  <div className="mt-0.5 text-[9px] text-slate-400 dark:text-dark-text3">
                    {visibleCount} of {allColumns.length} shown{config.onReorder ? " · drag rows to reorder" : ""}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                {config.onReset && <button type="button" disabled={config.disabled} onClick={config.onReset} className="h-7 rounded-md px-2 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-40 dark:text-indigo-300 dark:hover:bg-indigo-500/10">Reset</button>}
                {config.onShowAll && (
                  <button
                    type="button"
                    disabled={config.disabled || (visibleCount === allColumns.length && !config.deletedColumns?.length)}
                    onClick={config.onShowAll}
                    className="h-7 shrink-0 rounded-md px-2 text-[9px] font-bold text-indigo-600 hover:bg-indigo-50 disabled:opacity-40 dark:text-indigo-300 dark:hover:bg-indigo-500/10"
                  >
                    Show all
                  </button>
                )}
                </div>
              </div>

              {config.manageExistingColumns !== false && <div className="border-b border-dark-border px-3 py-2"><button type="button" disabled={config.disabled} onClick={() => { setOpen(false); existingColumnsConfig.onOpen?.(); setManageExistingOpen(true); }} className="flex w-full items-center gap-2 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-500/20 disabled:opacity-40 dark:text-indigo-300"><Plus size={13} /><span className="flex-1 text-left">Manage existing columns</span><ChevronDown size={13} className="-rotate-90" /></button></div>}
              {config.extraControls}
              <div className="max-h-60 overflow-y-auto p-1.5">
                {allColumns.map(column => {
                  const shown = isShown(column);
                  const colOverride = config.columnOverrides?.[column];
                  return (
                    <div
                      key={column}
                      draggable={!config.disabled && !config.lockedColumns?.includes(column) && shown && Boolean(config.onReorder)}
                      onDragStart={event => {
                        if (config.disabled || config.lockedColumns?.includes(column) || !shown || !config.onReorder) return;
                        setDraggedColumn(column);
                        event.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => setDraggedColumn("")}
                      onDragOver={event => {
                        if (!config.disabled && shown && draggedColumn && config.onReorder) event.preventDefault();
                      }}
                      onDrop={event => {
                        event.preventDefault();
                        if (!config.disabled && config.onReorder && draggedColumn && draggedColumn !== column) {
                          config.onReorder(draggedColumn, column);
                        }
                        setDraggedColumn("");
                      }}
                      className={`flex items-center gap-1.5 rounded-lg border px-1.5 py-1.5 text-[10px] font-semibold transition-colors ${
                        draggedColumn === column
                          ? "border-indigo-300 bg-indigo-50 opacity-60 dark:border-indigo-500/35 dark:bg-indigo-500/10"
                          : "border-transparent"
                      } ${
                        shown
                          ? "text-slate-800 hover:bg-indigo-50 dark:text-dark-text2 dark:hover:bg-indigo-500/10"
                          : "text-slate-400 hover:bg-slate-50 dark:text-dark-text3 dark:hover:bg-dark-bg3"
                      }`}
                    >
                      <GripVertical
                        size={12}
                        className={`shrink-0 ${shown && config.onReorder ? "cursor-grab active:cursor-grabbing" : "opacity-30"}`}
                      />
                      <input
                        type="checkbox"
                        aria-label={`Show ${config.columnLabel?.(column) || column}`}
                        disabled={config.disabled || config.lockedColumns?.includes(column)}
                        checked={shown}
                        onChange={() => currentToggle(column)}
                        className="tdo-switch order-last ml-auto"
                      />
                      {(config.onUpdateOverride || config.onColorColumn) && <>
                      {config.onUpdateOverride && <button
                        type="button"
                        disabled={config.disabled || !shown}
                        onClick={event => {
                          event.stopPropagation();
                          setColumnSubView(current => (current?.column === column && current.mode === "emoji" ? null : { column, mode: "emoji" }));
                        }}
                        title={colOverride?.emoji ? `Emoji: ${colOverride.emoji} (click to change)` : "Choose emoji for this column"}
                        className={`grid h-5 w-5 shrink-0 place-items-center rounded border text-xs transition-colors ${
                          colOverride?.emoji
                            ? "border-amber-400/50 bg-amber-500/15 leading-none dark:bg-amber-500/20"
                            : "border-slate-200 bg-slate-50 text-slate-400 hover:border-slate-300 hover:text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-dark-text"
                        } disabled:cursor-not-allowed disabled:opacity-30`}
                      >
                        {colOverride?.emoji || <Smile size={11} />}
                      </button>}
                      <button
                        type="button"
                        disabled={config.disabled || !shown}
                        onClick={event => {
                          event.stopPropagation();
                          if (config.onColorColumn) { setOpen(false); config.onColorColumn(column); } else setColumnSubView(current => (current?.column === column && current.mode === "color" ? null : { column, mode: "color" }));
                        }}
                        title={colOverride?.color ? `Color: ${colOverride.color} (click to change)` : "Choose color for this column"}
                        className={`grid h-5 w-5 shrink-0 place-items-center rounded border transition-colors ${
                          colOverride?.color
                            ? "border-black/20 shadow-xs"
                            : "border-slate-200 bg-slate-50 text-slate-400 hover:border-slate-300 hover:text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-dark-text"
                        } disabled:cursor-not-allowed disabled:opacity-30`}
                        style={colOverride?.color ? { backgroundColor: colOverride.color } : undefined}
                      >
                        {!colOverride?.color && <Palette size={11} />}
                      </button>
                      </>}
                      <span className="min-w-0 flex-1 truncate font-semibold" title={config.columnLabel?.(column) || column}>{config.columnLabel?.(column) || column}
                      </span>
                      {config.onConfigureColumn && config.canConfigureColumn?.(column) !== false && <button type="button" disabled={config.disabled} aria-label={`Configure ${config.columnLabel?.(column) || column}`} title={`Configure ${config.columnLabel?.(column) || column}`} onClick={() => { setOpen(false); setColumnSubView(null); config.onConfigureColumn?.(column); }} className="grid h-6 w-6 shrink-0 place-items-center rounded text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 disabled:opacity-40 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-300"><Settings2 size={10} /></button>}
                      {config.onDeleteColumn && config.canDeleteColumn?.(column) !== false && <button type="button" disabled={config.disabled} aria-label={`Delete ${config.columnLabel?.(column) || column} column from view`} title="Remove from this view; column data is retained" onClick={() => config.onDeleteColumn?.(column)} className="order-last grid h-6 w-6 shrink-0 place-items-center rounded text-slate-400 hover:bg-red-50 hover:text-red-500 disabled:opacity-40 dark:hover:bg-red-500/10 dark:hover:text-red-400"><Trash2 size={10} /></button>}
                    </div>
                  );
                })}
                {!!config.deletedColumns?.length && <div className="mt-1 border-t border-slate-200 pt-2 dark:border-dark-border">
                  <div className="px-1.5 pb-1 text-[9px] font-semibold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Deleted columns</div>
                  {config.deletedColumns.map(column => <div key={column} className="flex items-center justify-between gap-2 rounded-lg px-1.5 py-1.5 text-[10px] text-slate-600 dark:text-dark-text2"><span className="min-w-0 truncate" title={config.columnLabel?.(column) || column}>{config.columnLabel?.(column) || column}</span>{config.onRestoreColumn && <button type="button" disabled={config.disabled} aria-label={`Restore ${config.columnLabel?.(column) || column} column`} onClick={() => config.onRestoreColumn?.(column)} className="shrink-0 rounded border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-semibold text-indigo-700 hover:bg-indigo-500/20 disabled:opacity-40 dark:text-indigo-300">Restore</button>}</div>)}
                </div>}
              </div>

              {config.canAddColumn !== false && config.onAddColumn && (
                <div className="flex items-center justify-between gap-3 border-t border-slate-200 px-3 py-2.5 dark:border-dark-border">
                  <span className="text-[10px] font-semibold text-slate-500 dark:text-dark-text3">Create a custom column</span>
                  <button
                    type="button"
                    disabled={config.disabled}
                    onClick={() => {
                      setOpen(false);
                      config.onAddColumn?.();
                    }}
                    className="cursor-pointer rounded-md transition-colors focus-visible:ring-2 focus-visible:ring-dark-accent"
                  >
                    <ColumnPill label="Add column" tone="emerald" icon={<Plus size={12} />} />
                  </button>
                </div>
              )}
            </>
          )}
        </section>
        </AnchoredPopover>
      )}
      {manageExistingOpen && <ManageExistingColumnsDialog config={existingColumnsConfig} disabled={config.disabled} onClose={() => setManageExistingOpen(false)} />}
    </div>
  );
}

export function CustomizeViewButton({ onClick, disabled = false, loading = false, label }: {
  onClick: () => void; disabled?: boolean; loading?: boolean; label?: string;
}) {
  return <button type="button" disabled={disabled} onClick={onClick}
    aria-haspopup="dialog" className="btn-secondary inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap">
    <Settings2 size={12} aria-hidden />
    <span>{label || (loading ? "Loading..." : "Customize view")}</span>
  </button>;
}

export const CUSTOM_TEMPLATE_DATE_WINDOWS = [7, 14, 30, 60, 90] as const;
export const DASHBOARD_DATE_WINDOWS = [7, 30, 60, 90] as const;

export type DatePresetAction = {
  key: string; label: string; active: boolean; onSelect: () => void; disabled?: boolean; title?: string;
};

const DATE_PRESET_LABELS: Record<string, string> = { today: "Today", yesterday: "Yesterday", "24h": "24h", all: "All", mtd: "MTD", ytd: "YTD" };
export function datePresetActions<T extends string>(keys: readonly T[], active: string | null, onChange: (key: T) => void): DatePresetAction[] {
  return keys.map(key => ({ key, label: DATE_PRESET_LABELS[key] || key, active: active === key, onSelect: () => onChange(key) }));
}

export function calendarDateFilters(startDate: string, endDate: string, onChange: DateRangeControl["onChange"], options: {
  allowAll?: boolean; windows?: readonly number[]; today?: string; ariaLabel?: string; presetsInCalendar?: boolean;
} = {}) {
  const today = options.today ?? todayISO();
  const daysBeforeToday = (days: number) => {
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - days);
    return date.toISOString().slice(0, 10);
  };
  const yesterday = daysBeforeToday(1);
  const monthStart = `${today.slice(0, 7)}-01`;
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const windows = options.windows ?? DASHBOARD_DATE_WINDOWS;
  const days = endDate === today ? diffDays(startDate, endDate) : null;
  const active = days != null && windows.includes(days) ? days : null;
  const dates = [
    { key: "today", start: today, end: today },
    { key: "yesterday", start: yesterday, end: yesterday },
    { key: "mtd", start: monthStart, end: today },
    { key: "ytd", start: yearStart, end: today },
    ...(options.allowAll ? [{ key: "all", start: "", end: "" }] : []),
  ];
  return {
    period: { value: active, options: windows, onChange: (days: number) => onChange(daysBeforeToday(days - 1), today) },
    presets: dates.map(({ key, start, end }) => ({
      key, label: DATE_PRESET_LABELS[key],
      active: active === null && startDate === start && endDate === end,
      onSelect: () => onChange(start, end),
    })),
    dateRange: { startDate, endDate, onChange, ariaLabel: options.ariaLabel, presetsInCalendar: options.presetsInCalendar },
  };
}

/** Shared renderer for reporting presets and the range calendar. */
export function TemplateDateControls({ period, dateRange, presets }: {
  period?: PeriodControl; dateRange?: DateRangeControl; presets?: readonly DatePresetAction[];
}) {
  const quick = presets ?? defaultDatePresets(dateRange);
  const presetsInCalendar = dateRange?.presetsInCalendar;
  const options = presetsInCalendar ? [...periodPresets(period, quick), ...quick] : [];
  const quickLabel = dateRange?.singleDate ? "Quick dates" : "Quick ranges";
  const renderDropdown = (resetSelection: () => void) => <CustomDropdown
    ariaLabel={quickLabel} placeholder={quickLabel} portal matchTriggerWidth
    value={options.find(preset => preset.active)?.key ?? ""}
    disabled={period?.disabled}
    options={options.map(preset => ({ value: preset.key, label: preset.label, disabled: preset.disabled }))}
    onChange={key => {
      const preset = options.find(option => option.key === key);
      if (!preset) return;
      preset.onSelect();
      resetSelection();
    }}
  />;
  return <>
    {!presetsInCalendar && (period || quick.length > 0) && <PeriodButtons control={period} presets={quick} />}
    {dateRange && <CustomDateRangePicker iconOnly={dateRange.iconOnly} startDate={dateRange.startDate} endDate={dateRange.endDate}
      singleDate={dateRange.singleDate} maxDate={dateRange.maxDate}
      open={dateRange.open} onOpenChange={dateRange.onOpenChange}
      disabled={dateRange.disabled} ariaLabel={dateRange.ariaLabel} placeholder={dateRange.placeholder || dateRange.ariaLabel || "Date range"}
      onChange={dateRange.onChange} className="z-[115]"
      renderPresets={options.length ? renderDropdown : undefined} />}
  </>;
}

function defaultDatePresets(range?: DateRangeControl): DatePresetAction[] {
  if (!range) return [];
  return ([["today", "Today", 0], ["yesterday", "Yesterday", 1]] as const).map(([key, label, back]) => {
    const day = daysAgoISO(back);
    return { key, label, active: range.startDate === day && range.endDate === day, onSelect: () => range.onChange(day, day), disabled: range.disabled };
  });
}

function periodPresets(control: PeriodControl | undefined, presets: readonly DatePresetAction[]) {
  if (!control) return [];
  const singleDay = presets.some(preset => (preset.key === "today" || preset.key === "yesterday") && preset.active);
  return control.options.map(days => ({
    days, key: `${days}d`, label: `${days}d`, active: !singleDay && control.value === days,
    disabled: control.disabled, title: `Last ${days} days`, onSelect: () => control.onChange(days),
  }));
}

function PeriodButtons({ control, presets }: {
  control?: PeriodControl; presets: readonly DatePresetAction[];
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const periods = periodPresets(control, presets);
  const inlineQuick = presets.filter(preset => /^(7|14|30|60|90)d$/.test(preset.key));
  const overflow = [
    ...periods.filter(preset => preset.days > 90),
    ...presets.filter(preset => !inlineQuick.includes(preset)),
  ];
  const selected = overflow.find(preset => preset.active);
  const renderPreset = (preset: DatePresetAction) => <button key={preset.key} type="button" aria-pressed={preset.active}
    disabled={control?.disabled || preset.disabled} title={preset.title} onClick={preset.onSelect} className="disabled:opacity-45">{preset.label}</button>;
  if (!presets.length && !periods.length) return null;
  return <div data-shared-date-presets className="template-period-buttons tdo-days" aria-label={control?.label || "Reporting period"}>
    {periods.filter(preset => preset.days <= 90).map(renderPreset)}
    {inlineQuick.map(renderPreset)}
    {!!overflow.length && <>
      <span aria-hidden className="tdo-days-divider" />
      <button ref={moreRef} type="button" aria-label="More reporting periods" aria-haspopup="dialog" aria-expanded={moreOpen} aria-pressed={Boolean(selected)} disabled={control?.disabled} onClick={() => setMoreOpen(value => !value)} className="inline-flex items-center gap-1 disabled:opacity-45">{selected?.label || "More"}<ChevronDown size={12} /></button>
      {moreOpen && <AnchoredPopover anchorRef={moreRef} width={160} align="end" onClose={() => setMoreOpen(false)} className="rounded-xl border border-dark-border bg-dark-bg2 p-1.5 shadow-xl">
        <div role="dialog" aria-label="Reporting periods" className="flex flex-col gap-1">
          {overflow.map(preset => <button key={preset.key} type="button" aria-pressed={preset.active} disabled={control?.disabled || preset.disabled} onClick={() => { preset.onSelect(); setMoreOpen(false); }} className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs hover:bg-dark-bg3 disabled:opacity-45 ${preset.active ? "bg-indigo-500/10 text-indigo-500" : "text-dark-text"}`}>{preset.label}{preset.active && <Check size={13} />}</button>)}
        </div>
      </AnchoredPopover>}
    </>}
  </div>;
}

export type RefreshButtonProps = {
  onRefresh: () => void | Promise<unknown>; refreshing?: boolean; disabled?: boolean;
  label?: string; busyLabel?: string; title?: string; icon?: ReactNode;
  variant?: "primary" | "secondary";
};
export function RefreshButton({ onRefresh, refreshing = false, disabled = false, label = "Refresh", busyLabel = "Refreshing...", title, icon, variant = "primary" }: RefreshButtonProps) {
  const appearance = variant === "secondary" ? "btn-secondary h-9 shrink-0 whitespace-nowrap" : "btn-primary";
  return <button type="button" onClick={() => void onRefresh()} disabled={disabled || refreshing} aria-busy={refreshing}
    aria-label={refreshing ? busyLabel : label} title={title || label} className={`${appearance} inline-flex items-center gap-1.5 disabled:opacity-50`}>
    {icon ?? <RefreshCw size={11} aria-hidden="true" className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} />}
    <span>{refreshing ? busyLabel : label}</span>
  </button>;
}

export function FilterToolbar({ updatedAt, meta, pinned, columns, period, presets, dateRange, actions, exportAction, csvExport, beforeRefresh, refresh }: FilterToolbarProps) {
  const updated = updatedAt == null ? null : new Date(updatedAt instanceof Date ? updatedAt.getTime() : updatedAt);
  return <div className="tdo-filter-bar tdo-header-controls flex min-w-0 flex-wrap items-center justify-end gap-2">
    {updated && Number.isFinite(updated.getTime()) && <span className="tdo-updated">
      Updated {updated.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
    </span>}
    {meta}
    {pinned}
    {columns}
    <TemplateDateControls period={period} presets={presets} dateRange={dateRange} />
    {actions}
    {exportAction ?? (csvExport && <CsvExportButton {...csvExport} />)}
    {beforeRefresh}
    {refresh && <RefreshButton {...refresh} />}
  </div>;
}

export type DateRangeHeaderProps = {
  startDate: string; endDate: string; onStartDateChange: (value: string) => void; onEndDateChange: (value: string) => void;
  onRangeChange?: (start: string, end: string) => void; hideDateRange?: boolean;
  onRefresh?: () => void | Promise<unknown>; refreshing?: boolean; refreshDisabled?: boolean; refreshLabel?: string;
};
/** Compatibility API for date-aware reports, backed by the same preset/calendar renderer. */
export function DateRangeHeader({ startDate, endDate, onStartDateChange, onEndDateChange, onRangeChange, hideDateRange = false,
  onRefresh, refreshing = false, refreshDisabled = false, refreshLabel = "Refresh" }: DateRangeHeaderProps) {
  const setRange = (start: string, end: string) => {
    if (onRangeChange) onRangeChange(start, end);
    else { onStartDateChange(start); onEndDateChange(end); }
  };
  const dates = hideDateRange ? undefined : calendarDateFilters(startDate, endDate, (start, end) => setRange(start || daysAgoISO(29), end || todayISO()));
  return <FilterToolbar {...dates} refresh={onRefresh ? { onRefresh, refreshing, disabled: refreshDisabled, label: refreshLabel } : undefined} />;
}

/** Shared custom-page title, action, date, search and filter rail. */
export function Filters({
  title,
  description,
  identityIcon,
  meta,
  notice,
  updatedAt,
  pinned,
  period,
  presets,
  dateRange,
  columns,
  columnsMenu,
  primaryActions,
  onRefresh,
  refreshing = false,
  refreshLabel,
  refreshDisabled,
  refreshIcon,
  refreshBusyLabel,
  exportAction,
  csvExport,
  onCustomize,
  customizing = false,
  customizeLabel,
  search,
  filterControls,
  hasActiveFilters = false,
  onClearFilters,
  queryActions,
  queryTarget,
  className = "",
}: FiltersProps) {
  const workspace = useContext(OrdersToolbarContext);
  const inWorkspace = Boolean(workspace);
  const hasQueryRow = Boolean(search || filterControls || queryActions || (hasActiveFilters && onClearFilters));
  const toolbar = <FilterToolbar updatedAt={updatedAt}
    meta={meta && <div className="flex min-w-0 flex-wrap items-center gap-3 text-[10px] text-dark-text3">{meta}</div>}
    pinned={pinned} columns={columnsMenu ? <FiltersColumnsDropdown config={columnsMenu} /> : columns}
    period={period} presets={presets} dateRange={dateRange}
    actions={<>{notice && <div className="max-w-72 truncate text-[10px] text-amber-700 dark:text-amber-300">{notice}</div>}{primaryActions}</>}
    exportAction={exportAction} csvExport={csvExport}
    beforeRefresh={onCustomize && <CustomizeViewButton onClick={onCustomize} disabled={customizing} loading={customizing} label={customizeLabel} />}
    refresh={onRefresh ? { onRefresh, refreshing, disabled: refreshDisabled, label: refreshLabel, busyLabel: refreshBusyLabel, icon: refreshIcon } : undefined} />;

  return (
    <section className={`relative z-[90] min-w-0 space-y-3 ${className}`} aria-label="Page filters and actions">
      {inWorkspace ? <OrdersToolbar>{toolbar}</OrdersToolbar> : (
      <div className="tdo-header-row flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-[0_1_auto] items-center gap-3">
          {identityIcon}
          <div className="min-w-0">
            <PanelTitle className="truncate text-xl font-bold text-dark-text">{title}</PanelTitle>
            {description && <div className="mt-0.5 truncate text-xs text-dark-text3">{description}</div>}
          </div>
        </div>
        {/* Auto basis: when the actions don't fit beside a long title they move to the next row together, never one button alone. */}
        <div className="min-w-0 flex-[1_1_auto]">{toolbar}</div>
      </div>
      )}

      {hasQueryRow && (
        <OrdersFilters target={queryTarget}><div className="flex w-full flex-wrap items-center justify-between gap-3">
          {/* Auto basis: if the row is full the action buttons wrap as a group, so Clear all stays beside the filters. */}
          <div className="orders-filter-row flex min-w-0 flex-[1_1_auto] flex-wrap items-center gap-2">
            {search && (
              <label className="relative w-[225px] min-w-0 max-sm:w-full">
                <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  aria-label={search.ariaLabel || "Search table data"}
                  value={search.value}
                  disabled={search.disabled}
                  onChange={event => search.onChange(event.target.value)}
                  placeholder={search.placeholder || "Search table data..."}
                  className="input-field h-9 w-full pl-7"
                />
              </label>
            )}
            {filterControls}
            {hasActiveFilters && onClearFilters && (
              <button
                type="button"
                onClick={onClearFilters}
                data-clear-filters title="Clear active filters"
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200 bg-rose-50 px-3 text-[11px] font-semibold text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/15"
              >
                <X size={13} aria-hidden="true" />
                Clear all
              </button>
            )}
          </div>
          {queryActions && <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">{queryActions}</div>}
        </div></OrdersFilters>
      )}
    </section>
  );
}
