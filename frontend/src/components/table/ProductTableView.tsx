import { MoreHorizontal } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { Children, Fragment, cloneElement, createContext, isValidElement, useContext, useMemo, useRef, useState, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import ColorableTable from "./ColorableTable";
import { AdjustableCol, AdjustableColumnsProvider, useAdjustableTableWidth } from "./AdjustableColumns";
import { FilterToolbar, FiltersColumnsDropdown, PinnedColumnsDropdown, PinnedTableRow, ProductTableSortButton } from "../custom-pages/Filters";
import { PRODUCT_TABLE_HEADER_CELL } from "../ProductTableChrome";
import { useLocation } from "react-router-dom";
import { useDashboardMenu } from "../../context/DashboardMenuContext";
import { masterLinkedPage, useMasterLook } from "../../lib/masterShared";
import { usePanelColumns, type PanelCustomColumn } from "../panelColumns/usePanelColumns";
import { CustomCell, usePanelColumnsContext } from "../panelColumns/PanelColumnControls";
import { MasterFilterBarMount, useMasterTableFilters } from "./MasterTableFilters";
import { OrdersToolbar } from "../orders/OrdersToolbar";
import { useTableControlsTarget, type TableToolbarControls } from "./TableControlsWorkspace";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import "./productTableView.css";
import { compareTableCellValues } from "../../lib/tableSorting";

type Column = { key: string; label: string; width: number };
/** Columns added on Master Template, shown at the end of every Master-linked table; values are saved per page. */
type MasterColumns = { matches?: (rowId: string) => boolean; columns: PanelCustomColumn[]; values: Record<string, Record<string, string>>; canEdit: boolean;
  setValue: (rowId: string, columnId: string, value: string) => Promise<void>; setOptions: (columnId: string, options: string[]) => Promise<boolean> };
const MASTER_COLUMN_WIDTH = 180;
/** Sections for Master-linked routes that are not dashboard catalog entries. */
const ROUTE_SECTIONS: Record<string, string> = { "/inventory/oos": "product_errors", "/inventory/wholesale-oos": "w_list", "/orders/chargeback-risk": "chargeback_risk", "/bot-management": "settings" };
function currentUserId(): string | null {
  try { const user = JSON.parse(localStorage.getItem("tdo_user") || "null"); return user?.id != null ? String(user.id) : null; } catch { return null; }
}
type Layout = { master?: MasterColumns; columns: Column[]; order: string[]; pinned: string[]; visible: string[]; appearance: Record<string, { emoji?: string; color?: string }>; onHide?: (key: string) => void; onPin?: (key: string) => void; sortNative?: boolean; sort?: { key: string; direction: "asc" | "desc" } | null; onSort?: (key: string) => void };
const Context = createContext<Layout | null>(null);
export function useProductTableSort() {
  const layout = useContext(Context);
  return layout?.sort && !layout.sort.key.startsWith("master:") ? { index: layout.columns.findIndex(column => column.key === layout.sort!.key), direction: layout.sort.direction } : null;
}
const flatten = (children: ReactNode): ReactNode[] => Children.toArray(children).flatMap(node => isValidElement<{ children?: ReactNode }>(node) && node.type === Fragment ? flatten((node as ReactElement<any>).props.children) : [node]);
const labelOf = (node: ReactNode): string => flatten(node).map(child => {
  if (typeof child === "string" || typeof child === "number") return String(child);
  if (!isValidElement(child)) return "";
  const { label, children } = child.props as { label?: unknown; children?: ReactNode };
  return typeof label === "string" ? label : labelOf(children);
}).join(" ").replace(/\s+/g, " ").trim();
const utility = (column: Column) => column.key.startsWith("__") || /^(#|row|actions?|row details)$/i.test(column.label);

function SizedTable({ table, columns, extraWidth = 0, children }: { table: ReactElement<any>; columns: Column[]; extraWidth?: number; children: ReactNode }) {
  const width = useAdjustableTableWidth(columns) + extraWidth;
  return cloneElement(table, { "data-fixed-columns": true, className: `${table.props.className || ""} table-fixed border-separate border-spacing-0`, style: { ...table.props.style, tableLayout: "fixed", width: `max(100%, ${width}px)`, minWidth: "100%" } }, children);
}

function MasterColumnHeader({ column, layout }: { column: PanelCustomColumn; layout: Layout }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const key = `master:${column.id}`;
  return <>
    <ProductTableSortButton direction={layout.sort?.key === key ? layout.sort.direction : undefined} onSort={() => layout.onSort?.(key)}>{column.label}</ProductTableSortButton>
    <button ref={anchor} type="button" aria-label={`Manage ${column.label} column`} aria-haspopup="dialog" aria-expanded={open} className="inline-flex shrink-0 opacity-70 hover:opacity-100" onClick={() => setOpen(value => !value)}><MoreHorizontal size={12} /></button>
    {open && <AnchoredPopover anchorRef={anchor} width={240} onClose={() => setOpen(false)} className="rounded-md border border-dark-border bg-dark-bg2 p-3 shadow-xl">
      <div role="dialog" aria-label={`Manage ${column.label}`}>
        <button type="button" className="btn-secondary w-full text-xs" disabled={!layout.pinned.includes(key) && layout.pinned.length >= 2} onClick={() => { layout.onPin?.(key); setOpen(false); }}>{layout.pinned.includes(key) ? "Unpin column" : "Pin column"}</button>
        {layout.onHide && <button type="button" className="btn-secondary mt-2 w-full text-xs" onClick={() => { layout.onHide?.(key); setOpen(false); }}>Hide column for me</button>}
      </div>
    </AnchoredPopover>}
  </>;
}

/** React-owned row transformation keeps custom cells and their handlers intact. */
export function ProductDataRow({ children, masterHead, masterRowKey, ...props }: HTMLAttributes<HTMLTableRowElement> & { masterHead?: boolean; masterRowKey?: string | null }) {
  const layout = useContext(Context);
  if (!layout) return <tr {...props}>{children}</tr>;
  const cells = flatten(children);
  if (cells.length < layout.columns.length || cells.some(cell => isValidElement<any>(cell) && (cell as ReactElement<any>).props.colSpan > 1)) return <tr {...props}>{children}</tr>;
  const native = cells.slice(0, layout.columns.length);
  const keys = native.map((cell, index) => isValidElement<any>(cell) && layout.columns.some(column => column.key === (cell as ReactElement<any>).props["data-col"]) ? (cell as ReactElement<any>).props["data-col"] as string : layout.columns[index].key);
  const styled = cells.map((cell, index) => {
    if (!isValidElement<any>(cell)) return cell;
    const className = ((cell as ReactElement<any>).props.className || "").replace(/(?:^|\s)(?:!static|sticky|left-0)(?=\s|$)/g, " ");
    const column = layout.columns[index];
    const hasAction = (nodes: ReactNode): boolean => flatten(nodes).some(node => isValidElement<any>(node) && (Boolean((node as ReactElement<any>).props.onClick || (node as ReactElement<any>).props.onChange) || hasAction((node as ReactElement<any>).props.children)));
    const sortable = cell.type === "th" && column && !utility(column) && layout.sortNative && layout.onSort && !hasAction((cell as ReactElement<any>).props.children);
    return cloneElement(cell as ReactElement<any>, { className: `${className} ${cell.type === "th" ? PRODUCT_TABLE_HEADER_CELL : ""}`, style: { ...(cell as ReactElement<any>).props.style, left: undefined, boxShadow: undefined } }, sortable ? <ProductTableSortButton direction={layout.sort?.key === column.key ? layout.sort.direction : undefined} onSort={() => layout.onSort?.(column.key)}>{column.label}</ProductTableSortButton> : (cell as ReactElement<any>).props.children);
  });
  const master = layout.master;
  if (master?.columns.length) {
    const header = masterHead ?? native.every(cell => isValidElement(cell) && cell.type === "th");
    const sized = { width: MASTER_COLUMN_WIDTH, minWidth: MASTER_COLUMN_WIDTH };
    const rowKey = masterRowKey ?? ((props as Record<string, unknown>)["data-row-id"] as string | undefined) ?? null;
    // A Master filter or pill is picked and this row has a different value.
    if (!header && rowKey && master.matches && !master.matches(rowKey)) return null;
    keys.push(...master.columns.map(column => `master:${column.id}`));
    master.columns.forEach(column => styled.push(header
      ? <th key={`master:${column.id}`} data-master-col={column.id} style={sized} className={PRODUCT_TABLE_HEADER_CELL}><MasterColumnHeader column={column} layout={layout} /></th>
      : <td key={`master:${column.id}`} data-master-col={column.id} style={sized} className="px-2 py-1 text-center align-middle" onClick={event => event.stopPropagation()}>
        {rowKey ? <CustomCell column={column} rowId={rowKey} value={master.values[rowKey]?.[column.id] || ""} canEdit={master.canEdit} onSave={master.setValue} onOptions={master.setOptions} /> : null}
      </td>));
  }
  return <PinnedTableRow {...props} columnKeys={keys} order={layout.order} pinned={layout.pinned} visibleKeys={layout.visible} appearance={layout.appearance}>{styled}</PinnedTableRow>;
}

/** Opt-in Products presentation using the existing column manager and shared controls. */
export function ProductTableView({ id, children, className, label = id, order, onOrderChange, manageColumns = true, localControls = false, lockedColumns = [], fitToContainer = false, exportEnabled = true, onAddColumn, onConfigureColumn }: {
  id: string; children: ReactNode; className?: string; label?: string;
  order?: string[]; onOrderChange?: (keys: string[]) => void; manageColumns?: boolean; localControls?: boolean; lockedColumns?: string[];
  fitToContainer?: boolean;
  exportEnabled?: boolean;
  onAddColumn?: () => void;
  onConfigureColumn?: (label: string) => void;
}) {
  // Master Template columns: only on Master-linked pages, and only where the page has no added-column system of its own.
  const location = useLocation();
  const { dashboards } = useDashboardMenu();
  const look = useMasterLook();
  const ownColumns = usePanelColumnsContext();
  const linkedPage = masterLinkedPage(location.pathname, location.search);
  const section = !ownColumns && linkedPage && !look?.excludedPages?.includes(linkedPage.path)
    ? ROUTE_SECTIONS[location.pathname] || (location.pathname.startsWith("/custom-sheet") ? "custom_pages" : null) || [...dashboards].sort((a, b) => b.path.length - a.path.length).find(item => { const base = item.path.split("/:")[0]; return item.section && (location.pathname === base || location.pathname.startsWith(`${base}/`)); })?.section || null
    : null;
  const masterPanelKey = section ? `${section}.mt_${id.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 56)}` : "";
  const masterStore = usePanelColumns(masterPanelKey || "none", currentUserId(), Boolean(masterPanelKey));
  const masterColumns = useMemo(() => masterPanelKey ? masterStore.state.columns.filter(column => column.inherited) : [], [masterPanelKey, masterStore.state.columns]);
  const masterFilter = useMasterTableFilters(masterColumns, masterStore.state.values);
  const [savedOrder, setOrder] = useUserPreferenceState<string[]>(`${id}.columnOrder`, []);
  const [savedPins, setPins] = useUserPreferenceState<string[]>(`${id}.pinnedColumns`, []);
  const [hidden, setHidden] = useUserPreferenceState<string[]>(`${id}.hiddenColumns`, []);
  const [appearance, setAppearance] = useUserPreferenceState<Record<string, { emoji?: string; color?: string }>>(`${id}.appearance`, {});
  const table = flatten(children).find(node => isValidElement(node) && node.type === "table") as ReactElement<any> | undefined;
  const sections = table ? flatten(table.props.children) : [];
  const originalCols = sections.find(node => isValidElement(node) && node.type === "colgroup") as ReactElement<any> | undefined;
  const originalWidths = originalCols ? flatten(originalCols.props.children).map(node => isValidElement<any>(node) ? (node as ReactElement<any>).props.style?.width : undefined) : [];
  const head = sections.find(node => isValidElement(node) && node.type === "thead") as ReactElement<any> | undefined;
  const header = head ? flatten(head.props.children).filter(node => isValidElement(node) && node.type === "tr").at(-1) as ReactElement<any> | undefined : undefined;
  const labelCounts = new Map<string, number>();
  const columns: Column[] = header ? flatten(header.props.children).filter(node => isValidElement<any>(node) && (node.type === "th" || Boolean((node as ReactElement<any>).props.column && (node as ReactElement<any>).props.label))).map((node, index) => {
    const cell = node as ReactElement<any>;
    const rawLabel = (cell as ReactElement<any>).props.label || labelOf((cell as ReactElement<any>).props.children);
    const label = rawLabel || `Column ${index + 1}`;
    const occurrence = labelCounts.get(label) || 0;
    labelCounts.set(label, occurrence + 1);
    const width = typeof originalWidths[index] === "number" ? originalWidths[index] : cell.props.style?.width;
    return { key: (cell as ReactElement<any>).props["data-col"] || (!rawLabel ? `__utility:${index}` : `label:${label}:${occurrence}`), label, width: typeof width === "number" ? width : /^row$/i.test(label) ? 88 : /^(#|actions?|row details)$/i.test(label) || !rawLabel ? 64 : 160 };
  }) : [];
  const allColumns = [...columns, ...masterColumns.map(column => ({ key: `master:${column.id}`, label: column.label, width: MASTER_COLUMN_WIDTH }))];
  const controls = useTableControlsTarget(localControls || !columns.length ? "" : id, label);
  const [sort, setSort] = useState<{ key: string; direction: "asc" | "desc" } | null>(null);
  const sop = controls.scope.startsWith("sop.");
  const visible = allColumns.filter(column => !hidden.includes(column.key) || utility(column)).map(column => column.key);
  const pinned = savedPins.filter(key => visible.includes(key) && !utility(allColumns.find(column => column.key === key)!)).slice(0, 2);
  const preferredOrder = masterColumns.length && savedOrder.some(key => key.startsWith("master:")) ? savedOrder : order || savedOrder;
  const activeOrder = [...new Set([...allColumns.filter(column => utility(column) && !/actions?/i.test(column.label)).map(column => column.key), ...preferredOrder, ...allColumns.map(column => column.key)])].filter(key => visible.includes(key));
  const finalOrder = [...pinned, ...activeOrder.filter(key => !pinned.includes(key))];
  const changeOrder = (next: string[]) => {
    const merged = [...next, ...(order || savedOrder).filter(key => !next.includes(key))];
    setOrder(merged);
    onOrderChange?.(merged.filter(key => !key.startsWith("master:")));
  };
  const items = allColumns.filter(column => !utility(column));
  const layout: Layout = { master: masterColumns.length ? { matches: masterFilter.active ? masterFilter.matches : undefined, columns: masterColumns, values: masterStore.state.values, canEdit: masterStore.canEdit, setValue: masterStore.setValue, setOptions: masterStore.setOptions } : undefined, columns, order: activeOrder, pinned, visible, appearance, sort, sortNative: sop, onHide: manageColumns ? key => setHidden(previous => [...new Set([...previous, key])]) : undefined, onPin: key => setPins(previous => previous.includes(key) ? previous.filter(value => value !== key) : previous.length < 2 ? [...previous, key] : previous), onSort: key => setSort(previous => ({ key, direction: previous?.key === key && previous.direction === "asc" ? "desc" : "asc" })) };
  const primaryRow = (node: ReactNode): ReactElement<any> | undefined => Array.isArray(node) ? node.map(primaryRow).find(Boolean) : isValidElement<any>(node) && node.type === "tr" ? node : isValidElement<any>(node) && node.type === Fragment ? primaryRow((node as ReactElement<any>).props.children) : undefined;
  const cellText = (nodes: ReactNode): string => flatten(nodes).map(node => {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (!isValidElement<any>(node)) return "";
    if (node.type === "svg" || (node as ReactElement<any>).props["aria-hidden"]) return "";
    return String((node as ReactElement<any>).props.value ?? (node as ReactElement<any>).props.name ?? (node as ReactElement<any>).props.label ?? cellText((node as ReactElement<any>).props.children));
  }).join(" ").trim();
  const sortGroups = (nodes: ReactNode): ReactNode => {
    if (!Array.isArray(nodes)) return nodes;
    const present = nodes.filter(node => node !== null && node !== undefined && typeof node !== "boolean");
    if ((sop || sort?.key.startsWith("master:")) && sort && present.length > 1 && present.every(node => primaryRow(node))) {
      const index = columns.findIndex(column => column.key === sort.key);
      return [...present].sort((left, right) => {
        const value = (node: ReactNode) => { const row = primaryRow(node); if (sort.key.startsWith("master:")) { const rowId = row?.props["data-row-id"] ?? row?.key; return rowId == null ? "" : masterStore.state.values[String(rowId)]?.[sort.key.slice(7)] || ""; } const cell = flatten(row?.props.children)[index]; return isValidElement<any>(cell) ? String((cell as ReactElement<any>).props["data-sort-value"] ?? cellText((cell as ReactElement<any>).props.children)) : ""; };
        return compareTableCellValues(value(left), value(right), /date|time|updated/i.test(columns[index]?.label || "")) * (sort.direction === "asc" ? 1 : -1);
      });
    }
    return nodes.map(node => Array.isArray(node) ? sortGroups(node) : node);
  };
  // A row's saved values follow its React key (the record id); an index key is not a stable id, so those rows stay read-only.
  const transform = (nodes: ReactNode, inHead = false, parentKey: string | null = null): ReactNode => {
    return Children.map(sortGroups(nodes), (node, index) => {
      if (!isValidElement<any>(node)) return node;
      if (node.type === "colgroup") return null;
      const ownKey = node.key != null && String(node.key) !== String(index) ? String(node.key) : null;
      if (node.type === "tr") return <ProductDataRow key={node.key} masterHead={inHead} masterRowKey={(node as ReactElement<any>).props["data-row-id"] ?? ownKey ?? (index === 0 ? parentKey : null)} {...(node as ReactElement<any>).props} />;
      return (node as ReactElement<any>).props.children !== undefined ? cloneElement(node as ReactElement<any>, {}, transform((node as ReactElement<any>).props.children, inHead || node.type === "thead", node.type === Fragment ? ownKey : null)) : node;
    });
  };
  const extensionCols = originalCols ? flatten(originalCols.props.children).filter(node => isValidElement(node) && node.type !== "col") : [];
  const toolbarControls: TableToolbarControls = {
    pinned: <PinnedColumnsDropdown tabs={[{ value: id, label }]} selectedTab={id} columns={items} pinned={pinned} onTabChange={() => { }} onToggle={key => setPins(previous => previous.includes(key) ? previous.filter(value => value !== key) : previous.length < 2 ? [...previous, key] : previous)} onClear={() => setPins([])} />,
    columns: manageColumns && <FiltersColumnsDropdown config={{
      onAddColumn, canAddColumn: Boolean(onAddColumn),
      onConfigureColumn, canConfigureColumn: () => Boolean(onConfigureColumn),
      columns: items.map(column => column.label),
      visibleColumns: items.filter(column => visible.includes(column.key)).map(column => column.label),
      onToggleColumn: name => { const key = items.find(column => column.label === name)?.key; if (key) setHidden(previous => previous.includes(key) ? previous.filter(value => value !== key) : [...previous, key]); },
      onShowAll: () => setHidden([]),
      onReset: () => { setHidden([]); setOrder([]); setPins([]); setAppearance({}); },
      onReorder: (source, target) => { const from = items.find(column => column.label === source)?.key, to = items.find(column => column.label === target)?.key; if (!from || !to || pinned.includes(from) || pinned.includes(to)) return; const next = [...activeOrder]; next.splice(next.indexOf(from), 1); next.splice(next.indexOf(to), 0, from); changeOrder(next); },
      columnOverrides: Object.fromEntries(items.map(column => [column.label, appearance[column.key] || {}])),
      onUpdateOverride: (name, patch) => { const key = items.find(column => column.label === name)?.key; if (key) setAppearance(previous => ({ ...previous, [key]: { ...previous[key], ...Object.fromEntries(Object.entries(patch).map(([name, value]) => [name, value || undefined])) } })); },
    }} />,
    csvExport: exportEnabled ? { tableIds: [id], filename: `${id}.csv` } : undefined,
  };
  const toolbar = !localControls && controls.renderToolbar ? controls.renderToolbar(toolbarControls) : <FilterToolbar {...toolbarControls} />;
  if (!table || !columns.length) return <ColorableTable id={id} className={`product-table-view ${className || ""}`}>{children}</ColorableTable>;
  return <Context.Provider value={layout}><AdjustableColumnsProvider scope={id} columns={items} order={activeOrder} onOrderChange={changeOrder} locked={[...pinned, ...lockedColumns]}>
    {localControls ? toolbar : controls.target ? controls.selected && createPortal(toolbar, controls.target) : controls.standalone ? <OrdersToolbar>{toolbar}</OrdersToolbar> : null}
    <MasterFilterBarMount bar={masterFilter.bar} />
    <ColorableTable id={id} className={`product-table-view ${sop ? "sop-product-table" : ""} ${fitToContainer ? "product-table-fit" : ""} ${className || ""}`}>
      <SizedTable table={table} columns={finalOrder.map(key => allColumns.find(column => column.key === key)!)}><colgroup>{finalOrder.map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={allColumns.find(column => column.key === key)!.width} />)}{extensionCols}{masterColumns.length > 0 && Array.from({ length: Math.max(0, (header ? flatten(header.props.children).filter(node => isValidElement(node)).length : 0) - columns.length - extensionCols.length) }, (_, index) => <col key={`extra:${index}`} />)}</colgroup>{transform(table.props.children)}</SizedTable>
    </ColorableTable>
  </AdjustableColumnsProvider></Context.Provider>;
}
