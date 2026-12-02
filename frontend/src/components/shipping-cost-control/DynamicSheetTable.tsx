import { OrdersToolbar } from "../orders/OrdersToolbar";
import { FiltersColumnsDropdown, PinnedColumnsDropdown, PinnedTableRow, useTableColumnPins, type ColumnOverrides } from "../custom-pages/Filters";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import ProductSelect from "../products/ProductSelect";
import ColorableTable from "../table/ColorableTable";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { GripVertical, Plus } from "lucide-react";
import { CustomFilterToolbar } from "../custom-pages/CustomFilterToolbar";
import { ThemedTooltip } from "../ui/ThemedTooltip";
import { api } from "../../lib/api";
import type { ColumnColorRule, RowModalTabCustomization } from "../../features/dashboardCustomization";
import { ShippingRowModal } from "./ShippingRowModal";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { ColumnPill } from "../ColumnPill";
import { SmartKpiGrid } from "../data-workspace/SmartKpiGrid";

type Tools = { search: boolean; filter: boolean; table: boolean; columns: boolean; sorting: boolean; pagination: boolean };
type SheetRow = Record<string, string>;
const ColumnColorRulesContext = createContext<Record<string, ColumnColorRule[]>>({});

type BadgeTone = "green" | "amber" | "red" | "blue" | "purple" | "gray";

const statusTone = (header: string, value: string): BadgeTone | null => {
  if (!/(status|state|approval|sync|issue|result|priority|stage|flag)/i.test(header)) return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (/\b(missing|failed|error|rejected|inactive|not found|blocked|critical|high|no|red)\b/.test(normalized)) return "red";
  if (/\b(active|synced|complete|completed|approved|success|found|ready|resolved|passed|yes|green)\b/.test(normalized)) return "green";
  if (/\b(draft|pending|review|warning|waiting|hold|medium|yellow|amber|orange)\b/.test(normalized)) return "amber";
  if (/\b(new|open|progress|running|info|low)\b/.test(normalized)) return "blue";
  return "gray";
};

const badgeClasses: Record<BadgeTone, string> = {
  green: "border-emerald-500/25 bg-emerald-500/15 text-emerald-400",
  amber: "border-amber-500/25 bg-amber-500/15 text-amber-400",
  red: "border-red-500/25 bg-red-500/15 text-red-400",
  blue: "border-blue-500/25 bg-blue-500/15 text-blue-400",
  purple: "border-purple-500/25 bg-purple-500/15 text-purple-400",
  gray: "border-slate-500/25 bg-slate-500/15 text-slate-400",
};

function SheetCell({ header, value, rules }: { header: string; value: string; rules?: ColumnColorRule[] }) {
  const contextRules = useContext(ColumnColorRulesContext);
  const effectiveRules = rules || contextRules[header] || [];
  const displayValue = value || "—";
  const matchedRule = effectiveRules.find(rule => rule.value.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase());
  const tone: BadgeTone | null = matchedRule ? (matchedRule.color === "yellow" ? "amber" : matchedRule.color) : statusTone(header, value);
  return <ThemedTooltip content={displayValue}>{tone ? <span className={`inline-flex max-w-full items-center gap-1.5 truncate rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${badgeClasses[tone]}`}><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-80" /><span className="truncate">{displayValue}</span></span> : <span className="block max-w-full truncate">{displayValue}</span>}</ThemedTooltip>;
}

type CellEdit = { rowId: string; sourceRow: number; header: string; value: string; original: string };

const normalizeColumnOrder = (headers: string[], order: string[]) => [
  ...order.filter((header, index) => headers.includes(header) && order.indexOf(header) === index),
  ...headers.filter(header => !order.includes(header)),
];

type ShippingColumnType = "dropdown" | "text" | "date" | "url";

function ShippingAddColumn({ canEdit, onCreated }: { canEdit: boolean; onCreated: (name: string, type: ShippingColumnType, options: string[]) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [type, setType] = useState<ShippingColumnType>("dropdown");
  const [options, setOptions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const create = async () => {
    if (!canEdit || busy || !label.trim()) return;
    const values = type === "dropdown" ? options.split(",").map(value => value.trim()).filter(Boolean) : [];
    setBusy(true); setError("");
    try { await onCreated(label.trim(), type, values); setOpen(false); setLabel(""); setOptions(""); }
    catch (reason: any) { setError(reason?.message || "Could not create column."); }
    finally { setBusy(false); }
  };
  return <><button ref={anchor} type="button" disabled={!canEdit} onClick={() => setOpen(value => !value)} aria-haspopup="dialog" aria-expanded={open} className="cursor-pointer rounded-md transition-colors focus-visible:ring-2 focus-visible:ring-dark-accent disabled:opacity-50"><ColumnPill label="Add column" tone="emerald" icon={<Plus size={12} />} /></button>{open && <AnchoredPopover anchorRef={anchor} width={300} onClose={() => { if (!busy) setOpen(false); }} className="rounded-md border border-dark-border2 bg-dark-bg2 p-3 shadow-xl"><form aria-label="Add Shipping column" onSubmit={event => { event.preventDefault(); void create(); }} className="space-y-3"><label className="block text-xs font-semibold text-dark-text2">Column name<input autoFocus required maxLength={200} value={label} disabled={busy} onChange={event => setLabel(event.target.value)} className="input-field mt-1 h-9 w-full" /></label><label className="block text-xs font-semibold text-dark-text2">Type<ProductSelect value={type} disabled={busy} onChange={event => setType(event.target.value as ShippingColumnType)} className="input-field mt-1 h-9 w-full"><option value="dropdown">Dropdown</option><option value="text">Text</option><option value="url">URL</option><option value="date">Date</option></ProductSelect></label>{type === "dropdown" && <label className="block text-xs font-semibold text-dark-text2">Options<input value={options} disabled={busy} onChange={event => setOptions(event.target.value)} placeholder="Open, Review, Complete" className="input-field mt-1 h-9 w-full" /><span className="mt-1 block text-[10px] font-normal text-dark-text3">Separate values with commas.</span></label>}{error && <p role="alert" className="text-xs text-rose-400">{error}</p>}<button type="submit" disabled={busy || !label.trim()} className="btn-secondary h-9 w-full">{busy ? "Creating…" : "Create column"}</button></form></AnchoredPopover>}</>;
}

export function DynamicSheetTable({ headers, rows, tools, tabTitle, connectionId = "", canEdit = false, showKpis = false, modalTabs = [], columnColorRules = {}, canCustomizeModal = false, onModalTabsChange, onColumnColorRulesChange, onChanged }: { headers: string[]; rows: SheetRow[]; tools: Tools; tabTitle: string; connectionId?: string; canEdit?: boolean; showKpis?: boolean; modalTabs?: RowModalTabCustomization[]; columnColorRules?: Record<string, ColumnColorRule[]>; canCustomizeModal?: boolean; onModalTabsChange?: (tabs: RowModalTabCustomization[]) => Promise<void>; onColumnColorRulesChange?: (rules: Record<string, ColumnColorRule[]>) => Promise<void>; onChanged?: () => void | Promise<void> }) {
  const storageKey = connectionId ? `${connectionId}:${tabTitle}` : tabTitle;
  const [search, setSearch] = useState("");
  const [columnOverrides, setColumnOverrides] = useUserPreferenceState<ColumnOverrides>(`shippingSheet.${storageKey}.columnStyles`, {});
  const addColumnTrigger = useRef<HTMLSpanElement>(null);
  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`shipping-sheet-column-order:${storageKey}`) || "[]");
      return normalizeColumnOrder(headers, Array.isArray(saved) ? saved : []);
    } catch { return headers; }
  });
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`shipping-sheet-column-widths:${storageKey}`) || "{}");
      return saved && typeof saved === "object" ? saved : {};
    } catch { return {}; }
  });
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>(() => Object.fromEntries(headers.map(header => [header, true])));
  const [filterColumns, setFilterColumns] = useState<string[]>(() => headers.slice(1, 5));
  const [sortKey, setSortKey] = useState("");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [selectedRow, setSelectedRow] = useState<SheetRow | null>(null);
  const [editingCell, setEditingCell] = useState<CellEdit | null>(null);
  const [savingCell, setSavingCell] = useState(false);
  const [localEdits, setLocalEdits] = useState<Record<string, string>>({});
  const [editMessage, setEditMessage] = useState("");
  const [editError, setEditError] = useState("");
  const tableRootRef = useRef<HTMLDivElement>(null);
  const draggedColumnRef = useRef("");
  const suppressSortRef = useRef(false);
  const rowClickTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!editMessage && !editError) return;
    const timeout = window.setTimeout(() => { setEditMessage(""); setEditError(""); }, 5000);
    return () => window.clearTimeout(timeout);
  }, [editError, editMessage]);
  useEffect(() => {
    setColumnOrder(current => normalizeColumnOrder(headers, current));
  }, [headers]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`shipping-sheet-column-widths:${storageKey}`) || "{}");
      setColumnWidths(saved && typeof saved === "object" ? saved : {});
    } catch { setColumnWidths({}); }
  }, [storageKey]);
  useEffect(() => () => { if (rowClickTimerRef.current !== null) window.clearTimeout(rowClickTimerRef.current); }, []);
  const orderedHeaders = useMemo(() => normalizeColumnOrder(headers, columnOrder), [columnOrder, headers]);
  const effectiveRows = useMemo(() => rows.map(row => {
    const rowId = String(row._row_id || "");
    const next = { ...row };
    headers.forEach(header => { const key = `${rowId}\u0000${header}`; if (key in localEdits) next[header] = localEdits[key]; });
    return next;
  }), [headers, localEdits, rows]);
  const filterOptions = useMemo(() => Object.fromEntries(headers.map(header => [header, [...new Set(effectiveRows.map(row => row[header]).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).slice(0, 500)])), [effectiveRows, headers]);
  const filteredRows = useMemo(() => effectiveRows.filter(row => {
    if (search && !headers.some(header => String(row[header] || "").toLowerCase().includes(search.toLowerCase()))) return false;
    return Object.entries(filters).every(([header, value]) => !value || String(row[header] || "") === value);
  }), [effectiveRows, filters, headers, search]);
  const sortedRows = useMemo(() => !tools.sorting || !sortKey ? filteredRows : [...filteredRows].sort((a, b) => {
    const comparison = String(a[sortKey] || "").localeCompare(String(b[sortKey] || ""), undefined, { numeric: true });
    return sortDirection === "asc" ? comparison : -comparison;
  }), [filteredRows, sortDirection, sortKey, tools.sorting]);
  const pageSize = 50;
  const pages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const currentPage = Math.min(page, pages);
  const pageRows = tools.pagination ? sortedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize) : sortedRows;
  const shownHeaders = orderedHeaders.filter(header => visibleColumns[header] !== false);
  const pins = useTableColumnPins("shipping.dynamicColumnPins:" + storageKey, storageKey, shownHeaders.map(label => ({ key: label, label })));
  const tableWidth = shownHeaders.reduce((total, header) => total + (columnWidths[header] || 150), 0);
  const changeSort = (header: string) => { if (!tools.sorting || suppressSortRef.current) return; if (sortKey === header) setSortDirection(current => current === "asc" ? "desc" : "asc"); else { setSortKey(header); setSortDirection("asc"); } setPage(1); };
  const toggleFilterColumn = (header: string) => {
    setFilterColumns(current => current.includes(header) ? current.filter(item => item !== header) : [...current, header]);
    if (filterColumns.includes(header)) setFilters(current => { const next = { ...current }; delete next[header]; return next; });
  };
  const moveColumn = (from: string, to: string, placeAfter = false) => {
    setColumnOrder(current => {
      const next = normalizeColumnOrder(headers, current);
      const fromIndex = next.indexOf(from); const toIndex = next.indexOf(to);
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return next;
      const reordered = [...next]; const [moved] = reordered.splice(fromIndex, 1);
      let insertAt = toIndex + (placeAfter ? 1 : 0);
      if (fromIndex < insertAt) insertAt -= 1;
      reordered.splice(Math.max(0, Math.min(insertAt, reordered.length)), 0, moved);
      try { localStorage.setItem(`shipping-sheet-column-order:${storageKey}`, JSON.stringify(reordered)); } catch { /* preferences are best-effort */ }
      return reordered;
    });
  };
  const startColumnResize = (event: ReactPointerEvent<HTMLButtonElement>, header: string) => {
    event.preventDefault(); event.stopPropagation();
    const startX = event.clientX;
    const startWidth = columnWidths[header] || event.currentTarget.closest("th")?.getBoundingClientRect().width || 150;
    let finalWidth = startWidth;
    suppressSortRef.current = true;
    const move = (pointer: PointerEvent) => {
      finalWidth = Math.max(90, Math.min(600, startWidth + pointer.clientX - startX));
      setColumnWidths(current => ({ ...current, [header]: finalWidth }));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop);
      setColumnWidths(current => {
        const next = { ...current, [header]: Math.round(finalWidth) };
        try { localStorage.setItem(`shipping-sheet-column-widths:${storageKey}`, JSON.stringify(next)); } catch { /* preferences are best-effort */ }
        return next;
      });
      window.setTimeout(() => { suppressSortRef.current = false; }, 0);
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", stop, { once: true });
  };
  const handleEditableCellClick = (event: ReactMouseEvent<HTMLButtonElement>, row: SheetRow) => {
    event.stopPropagation();
    if (rowClickTimerRef.current !== null) window.clearTimeout(rowClickTimerRef.current);
    if (event.detail > 1) { rowClickTimerRef.current = null; return; }
    rowClickTimerRef.current = window.setTimeout(() => { setSelectedRow(row); rowClickTimerRef.current = null; }, 220);
  };
  useEffect(() => {
    const cells = Array.from(tableRootRef.current?.querySelectorAll<HTMLTableCellElement>("thead th") || []);
    const cleanIndicators = () => cells.forEach(cell => cell.classList.remove("border-l-2", "border-r-2", "border-indigo-500", "bg-indigo-500/10", "opacity-50"));
    const cleanups = cells.map((cell, index) => {
      const header = shownHeaders[index];
      cell.draggable = true;
      cell.title = `Drag ${header} left or right to reorder`;
      cell.classList.add("cursor-grab", "select-none");
      const start = (event: DragEvent) => { draggedColumnRef.current = header; suppressSortRef.current = true; cell.classList.add("opacity-50"); event.dataTransfer?.setData("text/plain", header); if (event.dataTransfer) event.dataTransfer.effectAllowed = "move"; };
      const over = (event: DragEvent) => { if (!draggedColumnRef.current || draggedColumnRef.current === header) return; event.preventDefault(); cleanIndicators(); const after = event.clientX > cell.getBoundingClientRect().left + cell.getBoundingClientRect().width / 2; cell.classList.add(after ? "border-r-2" : "border-l-2", "border-indigo-500", "bg-indigo-500/10"); };
      const drop = (event: DragEvent) => { event.preventDefault(); const from = draggedColumnRef.current || event.dataTransfer?.getData("text/plain") || ""; const after = event.clientX > cell.getBoundingClientRect().left + cell.getBoundingClientRect().width / 2; cleanIndicators(); if (from && from !== header) moveColumn(from, header, after); };
      const end = () => { cleanIndicators(); draggedColumnRef.current = ""; window.setTimeout(() => { suppressSortRef.current = false; }, 0); };
      cell.addEventListener("dragstart", start); cell.addEventListener("dragover", over); cell.addEventListener("drop", drop); cell.addEventListener("dragend", end);
      return () => { cell.draggable = false; cell.removeAttribute("title"); cell.classList.remove("cursor-grab", "select-none"); cell.removeEventListener("dragstart", start); cell.removeEventListener("dragover", over); cell.removeEventListener("drop", drop); cell.removeEventListener("dragend", end); };
    });
    return () => { cleanIndicators(); cleanups.forEach(cleanup => cleanup()); };
  }, [shownHeaders, storageKey]);
  const exportCsv = (exportHeaders: string[]) => {
    const csv = [exportHeaders.map(header => `"${header.replace(/"/g, '""')}"`).join(","), ...sortedRows.map(row => exportHeaders.map(header => `"${String(row[header] || "").replace(/"/g, '""')}"`).join(","))].join("\n");
    const anchor = document.createElement("a"); anchor.href = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`; anchor.download = "worksheet_export.csv"; anchor.click();
  };
  const startEditing = (row: SheetRow, header: string) => {
    const rowId = String(row._row_id || "");
    const sourceRow = Number(rowId.slice(rowId.lastIndexOf(":") + 1));
    if (!Number.isInteger(sourceRow) || sourceRow < 2) { setEditError("This row cannot be edited because its Sheet row could not be identified."); return; }
    const value = String(row[header] || "");
    setEditError(""); setEditMessage("");
    setEditingCell({ rowId, sourceRow, header, value, original: value });
  };
  const saveCell = async (edit: CellEdit) => {
    if (savingCell) return;
    if (edit.value === edit.original) { setEditingCell(current => current?.rowId === edit.rowId && current.header === edit.header ? null : current); return; }
    setSavingCell(true); setEditError(""); setEditMessage("");
    try {
      await api.shippingCostControl.updateCell({ connection_id: connectionId, tab: tabTitle, row: edit.sourceRow, column: edit.header, value: edit.value });
      setLocalEdits(current => ({ ...current, [`${edit.rowId}\u0000${edit.header}`]: edit.value }));
      setEditingCell(current => current?.rowId === edit.rowId && current.header === edit.header ? null : current); setEditMessage(`${edit.header} saved to Google Sheet.`);
    } catch (requestError: any) {
      setEditError(requestError?.message || "Could not update that cell.");
    } finally { setSavingCell(false); }
  };
  const addColumn = async (name: string, columnType: ShippingColumnType, options: string[]) => {
    setEditError(""); setEditMessage("");
    await api.shippingCostControl.addColumn({ connection_id: connectionId, tab: tabTitle, name, column_type: columnType, options });
    setEditMessage(`${name} added to Google Sheet.`);
    await onChanged?.();
  };
  const saveModalField = async (header: string, value: string) => {
    if (!selectedRow) return;
    const rowId = String(selectedRow._row_id || "");
    const sourceRow = Number(rowId.slice(rowId.lastIndexOf(":") + 1));
    if (!Number.isInteger(sourceRow) || sourceRow < 2) throw new Error("This row cannot be edited because its Sheet row could not be identified.");
    await api.shippingCostControl.updateCell({ connection_id: connectionId, tab: tabTitle, row: sourceRow, column: header, value });
    setLocalEdits(current => ({ ...current, [`${rowId}\u0000${header}`]: value }));
    setSelectedRow(current => current ? { ...current, [header]: value } : current);
    setEditMessage(`${header} saved to Google Sheet.`);
  };

  return <ColumnColorRulesContext.Provider value={columnColorRules}><div ref={tableRootRef} className="space-y-3">
    <SmartKpiGrid headers={headers} rows={filteredRows} enabled={showKpis} />
    {editError && <div role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-400">{editError}</div>}
    {editMessage && <div role="status" className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">{editMessage}</div>}
    {tools.table && shownHeaders.length > 0 && <OrdersToolbar><PinnedColumnsDropdown {...pins.menuProps} /></OrdersToolbar>}
    <CustomFilterToolbar headers={orderedHeaders} filterOptions={filterOptions} visibleColumns={visibleColumns} onToggleColumn={header => setVisibleColumns(current => ({ ...current, [header]: current[header] === false }))} onResetColumns={() => setVisibleColumns(Object.fromEntries(headers.map(header => [header, true])))} search={search} onSearchChange={value => { setSearch(value); setPage(1); }} columnFilters={filters} onColumnFilterChange={(header, value) => { setFilters(current => ({ ...current, [header]: value })); setPage(1); }} onClearAll={() => { setSearch(""); setFilters({}); setPage(1); }} totalCount={filteredRows.length} onExportCsv={exportCsv} showSearch={tools.search} showFilters={tools.filter} showColumns={false} filterColumns={filterColumns} onToggleFilterColumn={toggleFilterColumn} onResetFilterColumns={() => { setFilterColumns(orderedHeaders.slice(1, 5)); setFilters({}); }} onMoveColumn={moveColumn} trailingActions={<>{tools.columns && <FiltersColumnsDropdown config={{ columns: orderedHeaders, visibleColumns, onToggleColumn: header => setVisibleColumns(current => ({ ...current, [header]: current[header] === false })), onShowAll: () => setVisibleColumns(Object.fromEntries(headers.map(header => [header, true]))), onReset: () => { setVisibleColumns(Object.fromEntries(headers.map(header => [header, true]))); setColumnOrder(headers); }, onReorder: (from, to) => moveColumn(from, to, orderedHeaders.indexOf(from) < orderedHeaders.indexOf(to)), onDeleteColumn: header => setVisibleColumns(current => ({ ...current, [header]: false })), columnOverrides, onUpdateOverride: (header, patch) => setColumnOverrides(current => ({ ...current, [header]: { ...current[header], ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) } })), canAddColumn: canEdit, onAddColumn: () => addColumnTrigger.current?.querySelector("button")?.click() }} />}{canEdit && <span ref={addColumnTrigger}><ShippingAddColumn canEdit={canEdit} onCreated={addColumn} /></span>}</>} />
    {tools.table && <div className="overflow-auto rounded-lg border border-dark-border"><ColorableTable id="DynamicSheetTable-1"><table className="min-w-full table-fixed border-separate border-spacing-0 text-left text-xs" style={{ width: `${Math.max(760, tableWidth)}px` }}><colgroup>{pins.order.map(header => <col key={header} style={{ width: `${columnWidths[header] || 150}px` }} />)}</colgroup><thead className="sticky top-0 bg-dark-bg2 text-[10px] uppercase tracking-wider text-dark-text3"><PinnedTableRow {...pins.rowProps}>{shownHeaders.map(header => <th key={header} style={{ backgroundColor: columnOverrides[header]?.color }} className="group relative select-none whitespace-nowrap border-b border-dark-border px-3 py-3"><button type="button" disabled={!tools.sorting} onClick={() => changeSort(header)} className="flex max-w-[calc(100%-8px)] items-center gap-1.5 overflow-hidden uppercase disabled:cursor-default"><GripVertical size={13} aria-hidden="true" className="shrink-0 cursor-grab text-dark-text3 transition-colors group-hover:text-indigo-400" /><span className="truncate">{columnOverrides[header]?.emoji} {header}{sortKey === header ? (sortDirection === "asc" ? " ↑" : " ↓") : ""}</span></button><button type="button" draggable={false} aria-label={`Resize ${header} column`} title="Drag to resize column" onPointerDown={event => startColumnResize(event, header)} className="absolute right-0 top-0 flex h-full w-2 cursor-col-resize touch-none items-center justify-center"><span className="h-5 w-px rounded-full bg-dark-border transition-colors group-hover:bg-indigo-500" /></button></th>)}</PinnedTableRow></thead><tbody className="divide-y divide-dark-border/50">{pageRows.map((row, index) => { const rowId = String(row._row_id || index); return <PinnedTableRow {...pins.rowProps} key={rowId} onClick={() => setSelectedRow(row)} className="cursor-pointer hover:bg-dark-bg3/50">{shownHeaders.map(header => { const active = editingCell?.rowId === rowId && editingCell.header === header; return <td key={header} className="overflow-hidden px-3 py-2.5">{canEdit && active ? <input autoFocus disabled={savingCell} value={editingCell.value} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onChange={event => setEditingCell(current => current ? { ...current, value: event.target.value } : current)} onBlur={() => { if (editingCell) void saveCell(editingCell); }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setEditingCell(null); }} className="input-field h-8 w-full min-w-0 border-indigo-500/60 px-2 text-center text-xs" /> : canEdit ? <button type="button" title="Double-click to edit" onClick={event => handleEditableCellClick(event, row)} onDoubleClick={event => { event.stopPropagation(); if (rowClickTimerRef.current !== null) window.clearTimeout(rowClickTimerRef.current); rowClickTimerRef.current = null; startEditing(row, header); }} className="block w-full min-w-0 text-center"><SheetCell header={header} value={row[header] || ""} /></button> : <SheetCell header={header} value={row[header] || ""} />}</td>; })}</PinnedTableRow>; })}</tbody></table></ColorableTable>{!pageRows.length && <div className="py-12 text-center text-xs text-dark-text3">No matching rows.</div>}</div>}
    {tools.table && tools.pagination && pages > 1 && <div className="flex items-center justify-between text-xs text-dark-text3"><span>{sortedRows.length} rows</span><div className="flex items-center gap-2"><button className="tdo-pager-btn" disabled={currentPage <= 1} onClick={() => setPage(current => current - 1)}>Previous</button><span>Page {currentPage} of {pages}</span><button className="tdo-pager-btn" disabled={currentPage >= pages} onClick={() => setPage(current => current + 1)}>Next</button></div></div>}
    {selectedRow && <ShippingRowModal productStyle directInfoEditing rowPosition={filteredRows.findIndex(row => row._row_id === selectedRow._row_id) + 1} rowCount={filteredRows.length} onPreviousRow={filteredRows.findIndex(row => row._row_id === selectedRow._row_id) > 0 ? () => setSelectedRow(filteredRows[filteredRows.findIndex(row => row._row_id === selectedRow._row_id) - 1]) : undefined} onNextRow={filteredRows.findIndex(row => row._row_id === selectedRow._row_id) >= 0 && filteredRows.findIndex(row => row._row_id === selectedRow._row_id) < filteredRows.length - 1 ? () => setSelectedRow(filteredRows[filteredRows.findIndex(row => row._row_id === selectedRow._row_id) + 1]) : undefined} tabTitle={storageKey} row={selectedRow} headers={headers} rows={effectiveRows} tabs={modalTabs} columnColorRules={columnColorRules} canEdit={canEdit} canConfigure={canCustomizeModal} onClose={() => setSelectedRow(null)} onSaveField={saveModalField} onAddColumn={addColumn} onTabsChange={onModalTabsChange || (async () => undefined)} onColumnColorRulesChange={onColumnColorRulesChange || (async () => undefined)} />}
  </div></ColumnColorRulesContext.Provider>;
}
