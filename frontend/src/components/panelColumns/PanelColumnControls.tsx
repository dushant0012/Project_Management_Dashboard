import { PRODUCT_SHARE_COLUMNS, PRODUCT_SHARE_FILTERS, useProductByStyle, type MasterProductShare, type ProductShareColumn, type ProductShareFilter } from "../../lib/masterProductFields";
import { useMasterShared } from "../../lib/masterShared";
import { PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";
import { MasterFilterBarAnchor, MasterRowFilterMarker, useMasterTableFilters, type MasterTableFilter } from "../table/MasterTableFilters";
import { ColumnHeaderEmoji, ColumnHeaderPill, ColumnMoveGrip, useColumnMoveSelection } from "../table/ColumnMoveGrip";
import { renameHeaderContent } from "../table/headerContent";
import { changeColumnOrder, defaultColumnWidth } from "../table/AdjustableColumns";
import { EmojiLibraryPicker } from "../custom-pages/EmojiLibraryPicker";
import { DraggableColorPicker } from "../custom-pages/DraggableColorPicker";
import { CustomDropdown } from "../ui/CustomDropdown";
import { FiltersColumnsDropdown, PinnedColumnsDropdown, useTableColumnPins, type FiltersColumnsConfig } from "../custom-pages/Filters";
import { Modal } from "../panel/Modal";
import { Children, cloneElement, createContext, isValidElement, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Palette, Calendar, ChevronDown, CircleDot, Hash, MoreHorizontal, Plus, SquareCheck, Tags, ToggleRight, Type, X, type LucideIcon } from "lucide-react";
import { ColumnPill } from "../ColumnPill";
import { AddableCombo } from "../customer-master/AddableCombo";
import { DeleteColumnDialog } from "../DeleteColumnDialog";
import { DateField } from "../customer-master/DateTimePickers";
import { InlineAssetText } from "../stylehub/InlineAssetText";
import { ASSET_FIELD_CONTROL } from "../stylehub/StyleHubOptionCombo";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { usePagePrerequisite } from "../ui/PageLoadingBoundary";
import { hasChoices, PANEL_COLUMN_TYPE_HINTS, PANEL_COLUMN_TYPE_LABELS, PANEL_COLUMN_TYPE_ORDER, usePanelColumns, type PanelColumnType, type PanelCustomColumn } from "./usePanelColumns";

/** The colours the palette in an added column's header offers for that column's values. */
const VALUE_COLORS = [{ label: "Indigo", value: "#6366f1" }, { label: "Blue", value: "#2563eb" }, { label: "Teal", value: "#0d9488" }, { label: "Green", value: "#16a34a" }, { label: "Amber", value: "#d97706" }, { label: "Rose", value: "#e11d48" }, { label: "Purple", value: "#9333ea" }, { label: "Slate", value: "#475569" }];
const TYPE_ICONS: Record<PanelColumnType, LucideIcon> = { text: Type, number: Hash, checkbox: SquareCheck, toggle: ToggleRight, radio: CircleDot, select: ChevronDown, dropdown: Tags, date: Calendar };

/*
 * Pic Bank-style column controls for any table, mounted around a panel's
 * existing <th>/<td> children:
 *   <PC.Provider panelKey="returns"> … <PC.Toolbar /> … <tr><PC.Headers>{ths}</PC.Headers></tr>
 *   … <tr><PC.Cells rowId={row.id}>{tds}</PC.Cells></tr>
 * Native cells are only hidden or reordered, never re-rendered or changed.
 */

export type PanelColumnStyle = { emoji?: string; color?: string; label?: string };
type BaseColumn = { id: string; label: string; pinKey?: string; pinIgnored?: boolean };
type Sort = { id: string; direction: "asc" | "desc" } | null;
type SortValue = string | number | null | undefined;
export type PanelCustomHeaderProps = {
  column: PanelCustomColumn;
  canEdit: boolean;
  sort: "asc" | "desc" | null;
  onSort?: (direction: "asc" | "desc" | null) => void;
  onRename: (label: string) => Promise<void>;
  onDelete: () => Promise<void>;
};

type ContextValue = ReturnType<typeof usePanelColumns> & {
  columnStyles?: Record<string, PanelColumnStyle>;
  onColumnStyleChange?: (id: string, patch: Partial<PanelColumnStyle>) => void;
  moveSource: string | null;
  setMoveSource: (key: string | null) => void;
  baseColumns: BaseColumn[];
  register: (columns: BaseColumn[]) => void;
  baseVisibility: boolean;
  pins?: ReturnType<typeof useTableColumnPins>;
  allowCustom: boolean;
  sort: Sort;
  setSort: (sort: Sort) => void;
  renderCustomHeader?: (props: PanelCustomHeaderProps) => ReactNode;
  toggleSort: (id: string) => void;
  sortable: boolean;
  resizable: boolean;
  visibleColumns: PanelCustomColumn[];
  /** Starting width per column label, until the person resizes it (default 180px). */
  defaultWidths?: Record<string, number>;
  /** Filters and pills added on Master Template for the columns this page inherits. */
  masterFilter: MasterTableFilter;
  /** The added columns here are owned by Master Template: people can fill and hide them, but not rename or delete them. */
  structureLocked: boolean;
  /** Product columns switched on in Master Template for linked pages; shown once a row passes its style number. */
  productColumns: ProductShareColumn[];
  markStyleRows: () => void;
  /** Show "Add column" as the table's last header, after every column. */
  addAtEnd: boolean;
  /** Counts up each time the last header's "Add column" is pressed; the toolbar opens its form. */
  addRequest: number;
  requestAdd: () => void;
  /** The page sorts its rows itself (a server-paged table): which added column it is sorted by, and how to ask for a sort. */
  serverSort: { id: string | null; direction: "asc" | "desc" } | null;
  sortByServer: (columnId: string) => void;
};
const Context = createContext<ContextValue | null>(null);
const NO_MASTER_COLUMNS: PanelCustomColumn[] = [];
const NO_PRODUCT_COLUMNS: ProductShareColumn[] = [];
const NO_PRODUCT_FILTERS: ProductShareFilter[] = [];
/** Master Template's own tabs already show product data natively. */
const PRODUCT_NATIVE_PANELS = new Set(["products", "products.price", "products.sync", "products.custom_label", "products.kos_sku"]);

/** One product value (Stock, Sold, ...) from Master Template for the style in this row. */
function ProductFieldCell({ styleNo, column }: { styleNo: string; column: ProductShareColumn }) {
  const product = useProductByStyle(styleNo);
  return <span className="block truncate text-center text-xs tabular-nums text-dark-text" title={product ? column.format(product) : undefined}>{product === undefined ? "…" : product ? column.format(product) : "—"}</span>;
}
const EMPTY_SORT_INDICES: number[] = [];
const field = "h-8 w-full min-w-0 rounded-md border border-dark-border bg-transparent px-2 text-xs text-dark-text outline-none focus:border-dark-accent focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-60";
const action = "h-9 cursor-pointer rounded-md border border-dark-border bg-transparent px-3 text-xs font-semibold text-dark-text transition-colors duration-150 hover:border-dark-border2 focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50";

function userIdentifier(user: unknown): string | number | undefined {
  // Panels without an auth prop fall back to the signed-in user useAuth already stores.
  if (user === undefined) {
    try { user = JSON.parse(localStorage.getItem("tdo_user") || "null"); } catch { return undefined; }
  }
  if (!user || typeof user !== "object" || !("id" in user)) return undefined;
  return typeof user.id === "string" || (typeof user.id === "number" && Number.isFinite(user.id)) ? user.id : undefined;
}

function Provider({ panelKey, user, children, baseVisibility = false, pinScope, allowCustom = true, sortable = false, resizable = false, renderCustomHeader, columnStyles, onColumnStyleChange, defaultWidths, structureLocked = false, addAtEnd = false, sortedColumnId = null, sortedDirection = "asc", onSortColumn }: {
  defaultWidths?: Record<string, number>; structureLocked?: boolean; addAtEnd?: boolean;
  /** For a table whose page sorts the rows (server paging): the added column it is sorted by, the direction, and the request to sort by one. */
  sortedColumnId?: string | null; sortedDirection?: "asc" | "desc"; onSortColumn?: (columnId: string) => void;
  columnStyles?: Record<string, PanelColumnStyle>; onColumnStyleChange?: (id: string, patch: Partial<PanelColumnStyle>) => void;
  panelKey: string; user?: unknown; children: ReactNode; baseVisibility?: boolean; pinScope?: string; allowCustom?: boolean; sortable?: boolean;
  resizable?: boolean; renderCustomHeader?: (props: PanelCustomHeaderProps) => ReactNode;
}) {
  const store = usePanelColumns(panelKey, userIdentifier(user), allowCustom);
  usePagePrerequisite(store.loading);
  // Panels with their own appearance persistence keep it; all others get the
  // same per-user color and emoji support through the shared column layout.
  const effectiveStyles = useMemo(() => ({ ...store.state.styles, ...columnStyles }), [store.state.styles, columnStyles]);
  const changeColumnStyle = useCallback((id: string, patch: Partial<PanelColumnStyle>) => {
    if (onColumnStyleChange) onColumnStyleChange(id, patch);
    else store.setStyle(id, patch);
  }, [onColumnStyleChange, store.setStyle]);
  const [baseColumns, setBaseColumns] = useState<BaseColumn[]>([]);
  const [sort, setSort] = useState<Sort>(null);
  const [addRequest, setAddRequest] = useState(0);
  const requestAdd = useCallback(() => setAddRequest(count => count + 1), []);
  // The page's sort handler changes every render; the headers get one that does not.
  const onSortColumnRef = useRef(onSortColumn);
  onSortColumnRef.current = onSortColumn;
  const sortByServer = useCallback((columnId: string) => onSortColumnRef.current?.(columnId), []);
  const hasServerSort = Boolean(onSortColumn);
  const serverSort = useMemo(() => hasServerSort ? { id: sortedColumnId, direction: sortedDirection } : null, [hasServerSort, sortedColumnId, sortedDirection]);
  const [moveSource, setMoveSource] = useColumnMoveSelection();
  useEffect(() => { setSort(null); setMoveSource(null); }, [panelKey, setMoveSource]);
  const toggleSort = useCallback((id: string) => setSort(active =>
    active?.id === id ? active.direction === "asc" ? { id, direction: "desc" } : null : { id, direction: "asc" }), []);
  const register = useCallback((next: BaseColumn[]) => {
    setBaseColumns(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  }, []);
  const inheritedColumns = useMemo(() => { const list = store.state.columns.filter(column => column.inherited); return list.length ? list : NO_MASTER_COLUMNS; }, [store.state.columns]);
  const masterShared = useMasterShared();
  const productShare = masterShared.values["master.productColumns"]?.value as MasterProductShare | undefined;
  const [styleRows, setStyleRows] = useState(false);
  const markStyleRows = useCallback(() => setStyleRows(true), []);
  const shareHere = styleRows && !PRODUCT_NATIVE_PANELS.has(panelKey);
  const productColumns = useMemo(() => { const list = shareHere ? PRODUCT_SHARE_COLUMNS.filter(column => productShare?.columns?.includes(column.key)) : []; return list.length ? list : NO_PRODUCT_COLUMNS; }, [shareHere, productShare]);
  const productFilters = useMemo(() => { const list = shareHere ? PRODUCT_SHARE_FILTERS.filter(filter => productShare?.filters?.includes(filter.key)) : []; return list.length ? list : NO_PRODUCT_FILTERS; }, [shareHere, productShare]);
  const masterFilter = useMasterTableFilters(inheritedColumns, store.state.values, productFilters);
  const visibleColumns = useMemo(() => {
    const hidden = new Set(store.state.hidden);
    return allowCustom ? store.state.columns.filter(column => !hidden.has(column.id)) : [];
  }, [allowCustom, store.state.columns, store.state.hidden]);
  const pinOptions = pinScope ? [
    ...baseColumns.filter(column => !column.pinIgnored && (!baseVisibility || !store.state.hidden.includes(column.id)))
      .map(column => ({ key: column.pinKey || column.id, label: column.label })),
    ...visibleColumns.map(column => ({ key: column.id, label: columnStyles?.[column.id]?.label || column.label })),
  ] : [];
  const pins = useTableColumnPins("panel-column-pins:" + panelKey, pinScope || "", pinOptions, { enabled: Boolean(pinScope) });
  const context = useMemo<ContextValue>(() => Object.assign({}, store, {
    serverSort, sortByServer, addAtEnd, addRequest, requestAdd, masterFilter, structureLocked, productColumns, markStyleRows, columnStyles: effectiveStyles, onColumnStyleChange: changeColumnStyle, baseColumns, register, baseVisibility, pins: pinScope ? pins : undefined, allowCustom, sort, setSort, toggleSort, sortable, resizable, visibleColumns, renderCustomHeader, defaultWidths, moveSource, setMoveSource,
  }), [serverSort, sortByServer, addAtEnd, addRequest, requestAdd, masterFilter, structureLocked, productColumns, markStyleRows, store, effectiveStyles, changeColumnStyle, baseColumns, register, baseVisibility, pinScope, pins, allowCustom, sort, toggleSort, sortable, resizable, visibleColumns, renderCustomHeader, defaultWidths, moveSource, setMoveSource]);
  return <Context.Provider value={context}>{children}</Context.Provider>;
}

/** Read labels from JSX already supplied by the panel; never execute its components. */
function labelOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!isValidElement<{ label?: unknown; children?: ReactNode; "aria-label"?: string }>(node)) {
    return Children.toArray(node).map(child => typeof child === "string" || typeof child === "number" ? String(child) : "").join(" ");
  }
  if (typeof node.props.label === "string") return node.props.label;
  return Children.toArray(node.props.children).map(labelOf).filter(Boolean).join(" ") || node.props["aria-label"] || "";
}

/** Every column the manager lists, in the user's saved order (new columns go last). */
export function orderedColumns(context: ContextValue): (BaseColumn & { custom: boolean })[] {
  const all = [
    ...(context.baseVisibility ? context.baseColumns : []).map(column => ({ ...column, custom: false })),
    ...(context.allowCustom ? context.state.columns : []).map(column => ({ id: column.id, label: column.label, custom: true })),
  ];
  const rank = new Map(context.state.order.map((id, index) => [id, index]));
  return all.map((column, index) => ({ column, index }))
    .sort((a, b) => (rank.get(a.column.id) ?? 10_000 + a.index) - (rank.get(b.column.id) ?? 10_000 + b.index))
    .map(item => item.column);
}

/** Native nodes + one node per custom column, hidden ones removed, in the saved order. */
export function arrange(context: ContextValue | null, native: ReactNode, custom: (column: PanelCustomColumn) => ReactNode): ReactNode {
  if (!context) return native;
  const nativeNodes = Children.toArray(native);
  const byId = new Map<string, ReactNode>();
  nativeNodes.forEach((node, index) => { const id = context.baseColumns[index]?.id; if (id) byId.set(id, node); });
  context.visibleColumns.forEach(column => byId.set(column.id, custom(column)));
  const hidden = new Set(context.state.hidden);
  const unchanged = !context.state.order.length && !(context.baseVisibility && context.baseColumns.some(column => hidden.has(column.id)));
  if (unchanged || !context.baseVisibility) {
    // Native columns keep their own order; customs follow (or slot in by saved order among themselves).
    const nativeShown = context.baseVisibility ? nativeNodes.filter((_, index) => !hidden.has(context.baseColumns[index]?.id)) : nativeNodes;
    const customs = orderedColumns(context).filter(column => column.custom && !hidden.has(column.id)).map(column => byId.get(column.id));
    return pinnedPanelOrder(context, [...nativeShown, ...customs]);
  }
  const result: ReactNode[] = [];
  for (const column of orderedColumns(context)) {
    if (hidden.has(column.id) || !byId.has(column.id)) continue;
    result.push(byId.get(column.id));
  }
  // Native nodes with no registered column (e.g. a trailing actions cell) stay at the end.
  nativeNodes.forEach((node, index) => { if (!context.baseColumns[index]) result.push(node); });
  return pinnedPanelOrder(context, result);
}

function panelPinIndex(context: ContextValue | null, id: string): number {
  const key = context?.baseColumns.find(column => column.id === id)?.pinKey || id;
  return context?.pins?.rowProps.pinned.indexOf(key) ?? -1;
}

function pinnedPanelOrder(context: ContextValue, nodes: ReactNode[]): ReactNode {
  if (!context.pins?.rowProps.pinned.length) return nodes;
  const rank = (node: ReactNode) => {
    const pin = isValidElement<{ columnId?: string }>(node) ? panelPinIndex(context, node.props.columnId || "") : -1;
    return pin < 0 ? Infinity : pin;
  };
  return [...nodes].sort((left, right) => rank(left) - rank(right));
}

function PanelPinnedCell({ child, index, last }: { child: ReactElement<any>; index: number; last: boolean }) {
  const headerRef = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    const table = header?.closest("table");
    if (!header || !table) return;
    const measure = () => table.style.setProperty("--panel-first-pin-width", header.offsetWidth + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [index, last, child.type]);
  return cloneElement(child, {
    ...(child.type === "th" && index === 0 && !last ? { ref: headerRef } : {}),
    className: (child.props.className || "") + " !bg-dark-bg2 border-r border-dark-border",
    style: {
      ...child.props.style, position: "sticky", left: index === 0 ? 0 : "var(--panel-first-pin-width, 0px)",
      zIndex: child.type === "th" ? 70 : 30,
      boxShadow: last ? "-4px 0 0 0 rgb(var(--bg2)), 6px 0 8px -6px rgba(0,0,0,0.30)" : "-4px 0 0 0 rgb(var(--bg2))"
    },
  });
}

function applyPanelPin(context: ContextValue | null, id: string, child: ReactNode): ReactNode {
  const index = panelPinIndex(context, id);
  if (index < 0 || !isValidElement(child) || (child.type !== "th" && child.type !== "td")) return child;
  return <PanelPinnedCell child={child} index={index} last={index === (context?.pins?.rowProps.pinned.length ?? 0) - 1} />;
}

function Pinned() {
  const pins = useContext(Context)?.pins;
  return pins && pins.menuProps.columns.length > 0 ? <PinnedColumnsDropdown key={pins.menuProps.selectedTab} {...pins.menuProps} /> : null;
}

/**
 * Custom cells copy the look of the table they sit in: the class list of the
 * last native <th>/<td>, minus anything positional (sticky, widths, z-index,
 * alignment), so padding, text size, borders and colours match each table.
 */
const POSITIONAL = /^(sticky|left-|right-|top-|z-|w-|min-w-|max-w-|text-(left|right|center)$|col-span|row-span|hidden$|group$)/;
export function borrowClass(native: ReactNode, tag: "th" | "td", fallback: string): string {
  const cells = Children.toArray(native).filter(node => isValidElement<{ className?: unknown }>(node) && node.type === tag);
  const last = cells[cells.length - 1];
  const className = isValidElement<{ className?: unknown }>(last) && typeof last.props.className === "string" ? last.props.className : "";
  const kept = className.split(/\s+/).filter(token => token && !POSITIONAL.test(token.replace(/^[a-z-]+:/, "")));
  return kept.length ? kept.join(" ") : fallback;
}

export function moveColumn(context: ContextValue, from: string, to: string) {
  if (!from || from === to) return;
  const ids = orderedColumns(context).map(column => column.id);
  const fromIndex = ids.indexOf(from);
  const toIndex = ids.indexOf(to);
  if (fromIndex < 0 || toIndex < 0) return;
  const [moved] = ids.splice(fromIndex, 1);
  ids.splice(toIndex, 0, moved);
  context.setOrder(ids);
}

function styledPanelCell(context: ContextValue | null, id: string, child: ReactNode, header: boolean): ReactNode {
  const style = context?.columnStyles?.[id];
  if (!style || !isValidElement<any>(child)) return child;
  const element = child as ReactElement<any>;
  // A column's colour is for its values (the td[data-col-color] rules in index.css), as the palette of a built-in column is;
  // the header keeps the colour every header has, and the cells keep the table's background.
  return cloneElement(element, style.color && !header ? { "data-col-color": "", style: { ...element.props.style, "--pc-col": style.color } } : {},
    header ? <span className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap">{style.emoji && <ColumnHeaderEmoji emoji={style.emoji} />}{style.label ? renameHeaderContent(element.props.children, labelOf(element.props.children), style.label) : element.props.children}</span> : element.props.children);
}

function columnLabel(context: ContextValue | null, columnId: string): string {
  if (columnId.startsWith("base:")) return columnId.split(":").slice(2).join(":");
  return context?.columnStyles?.[columnId]?.label || context?.state.columns.find(column => column.id === columnId)?.label || "";
}

/** Wide enough for the shared header pill (grip, palette, full label). A saved width can only make it wider. */
function widthOf(context: ContextValue | null, columnId: string): number {
  const label = columnLabel(context, columnId);
  const preset = (label && context?.defaultWidths?.[label]) || 180;
  // +48 covers the header cell padding and the custom-column menu icon on top of the shared pill chrome.
  const floor = label ? Math.max(preset, defaultColumnWidth({ key: columnId, label, width: preset }) + 48) : preset;
  return Math.max(floor, context?.state.widths[columnId] || 0);
}

function ManagedHeader({ child, columnId }: { child: ReactNode; columnId: string }) {
  const context = useContext(Context);
  child = styledPanelCell(context, columnId, child, true);
  if (!context?.resizable || !isValidElement<any>(child) || child.type !== "th") return <>{applyPanelPin(context, columnId, child)}</>;
  const element = child as ReactElement<any>;
  const width = widthOf(context, columnId);
  const startResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault(); event.stopPropagation();
    const startX = event.clientX;
    const startWidth = event.currentTarget.parentElement?.getBoundingClientRect().width || width;
    const move = (pointer: PointerEvent) => context.setWidth(columnId, startWidth + pointer.clientX - startX);
    const stop = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
  };
  return applyPanelPin(context, columnId, cloneElement(element, {
    style: { position: element.props.className?.includes("sticky") ? undefined : "relative", textAlign: "center", ...(element.props.style || {}), width, minWidth: width, maxWidth: width },
    onDragOver: (event: ReactDragEvent) => { event.preventDefault(); element.props.onDragOver?.(event); },
    onDrop: (event: ReactDragEvent) => { event.preventDefault(); moveColumn(context, event.dataTransfer.getData("application/x-panel-column"), columnId); element.props.onDrop?.(event); },
  }, <><ColumnHeaderPill grip={<ColumnMoveGrip columnKey={columnId} label={labelOf(element.props.children) || columnId} selected={context.moveSource} onSelect={context.setMoveSource}
    onSwap={(from, to) => { context.setOrder(changeColumnOrder(orderedColumns(context).map(column => column.id), from, to, true)); }}
    onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("application/x-panel-column", columnId); }} />}>
    {element.props.children}
  </ColumnHeaderPill><button type="button" aria-label="Resize column" title="Drag to resize column" onClick={event => event.stopPropagation()} onPointerDown={startResize} className="absolute right-0 top-0 h-full w-2 cursor-col-resize touch-none"><span className="mx-auto block h-5 w-px rounded bg-dark-border hover:bg-dark-accent" /></button></>));
}

function ManagedCell({ child, columnId }: { child: ReactNode; columnId: string }) {
  const context = useContext(Context);
  child = styledPanelCell(context, columnId, child, false);
  if (!context?.resizable || !isValidElement<any>(child) || child.type !== "td") return <>{applyPanelPin(context, columnId, child)}</>;
  const element = child as ReactElement<any>;
  const width = widthOf(context, columnId);
  return applyPanelPin(context, columnId, cloneElement(element, { style: { ...(element.props.style || {}), width, minWidth: width, maxWidth: width } }));
}

/** The last header's "Add column" shows for people who can add columns, when the table asked for it. */
const ADD_AT_END_WIDTH = 150;
const showsAddAtEnd = (context: ContextValue | null) => Boolean(context?.addAtEnd && context.allowCustom && context.canEdit);

function Headers({ children, sortableIndices = EMPTY_SORT_INDICES }: { children?: ReactNode; sortableIndices?: number[] }) {
  const context = useContext(Context);
  const descriptors = useMemo(() => Children.toArray(children).map((child, index) => {
    const label = labelOf(child) || `Column ${index + 1}`;
    const pin = isValidElement<{ "data-pin-key"?: string; "data-pin-ignore"?: boolean }>(child) ? child.props : undefined;
    return { id: `base:${index}:${label}`, label, pinKey: pin?.["data-pin-key"], pinIgnored: pin?.["data-pin-ignore"] };
  }), [children]);
  const register = context?.register;
  useLayoutEffect(() => { register?.(descriptors); }, [register, descriptors]);
  const sortable = context?.sortable;
  const sort = context?.sort;
  const toggleSort = context?.toggleSort;
  const headers = useMemo(() => sortable ? Children.toArray(children).map((child, index) => {
    if (!sortableIndices.includes(index) || !isValidElement<{ children?: ReactNode; "aria-sort"?: "ascending" | "descending" | "none" }>(child) || child.type !== "th") return child;
    const descriptor = descriptors[index];
    const selected = sort?.id === descriptor.id;
    return cloneElement(child, { "aria-sort": selected ? sort?.direction === "asc" ? "ascending" : "descending" : "none" },
      <button type="button" onClick={() => toggleSort?.(descriptor.id)} className="cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-dark-accent">
        <ColumnPill label={descriptor.label} tone="slate" icon={selected ? sort?.direction === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} /> : undefined} />
      </button>);
  }) : children, [children, descriptors, sortableIndices, sortable, sort, toggleSort]);
  const managedHeaders = context ? Children.toArray(headers).map((child, index) => <ManagedHeader key={context.baseColumns[index]?.id || index} child={child} columnId={context.baseColumns[index]?.id || `base:${index}`} />) : headers;
  const headClass = borrowClass(children, "th", "border-b border-dark-border bg-dark-bg2 px-3 py-2 font-medium");
  return <>{arrange(context, managedHeaders, column => <ManagedHeader key={column.id} columnId={column.id} child={
    <th scope="col" className={`${headClass} relative text-center align-middle`}><CustomHeader column={column} /></th>
  } />)}{context?.productColumns.map(column => <th key={`product:${column.key}`} scope="col" data-product-col={column.key} title="From Master Template" style={{ width: 130, minWidth: 130 }} className={`${headClass} relative text-center align-middle`}><span className={PRODUCT_TABLE_HEADER_PILL}>{column.label}</span></th>)}{showsAddAtEnd(context) && <th scope="col" data-pin-ignore style={{ width: ADD_AT_END_WIDTH, minWidth: ADD_AT_END_WIDTH }} className={`${headClass} relative text-center align-middle`}>
    <button type="button" onClick={context!.requestAdd} title="Add a column to this table" className="inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-dashed border-dark-border2 px-2.5 text-[11px] font-semibold normal-case tracking-normal text-dark-text3 transition-colors hover:border-indigo-400 hover:bg-indigo-500/10 hover:text-indigo-600 focus-visible:ring-2 focus-visible:ring-dark-accent dark:hover:text-indigo-300">
      <span aria-hidden className="grid h-4 w-4 place-items-center rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"><Plus size={11} strokeWidth={2.5} /></span>Add column
    </button>
  </th>}{context?.masterFilter.bar ? <MasterFilterBarAnchor bar={context.masterFilter.bar} /> : null}</>;
}

function Cells({ children, rowId, styleNo }: { children?: ReactNode; rowId?: string | number | null; sortValues?: SortValue[];
  /** The product style this row is about. Lets Master Template's product columns and filters show on this page. */
  styleNo?: string | null }) {
  const context = useContext(Context);
  const style = typeof styleNo === "string" && styleNo.trim() ? styleNo.trim() : null;
  const markStyleRows = context?.markStyleRows;
  useEffect(() => { if (style) markStyleRows?.(); }, [style, markStyleRows]);
  const validId = (typeof rowId === "string" && rowId.trim() !== "") || (typeof rowId === "number" && Number.isFinite(rowId));
  const cellClass = borrowClass(children, "td", "border-b border-dark-border/70 px-3 py-2");
  const managedCells = context ? Children.toArray(children).map((child, index) => <ManagedCell key={context.baseColumns[index]?.id || index} child={child} columnId={context.baseColumns[index]?.id || `base:${index}`} />) : children;
  return <>{arrange(context, managedCells, column => (
    <ManagedCell key={column.id} columnId={column.id} child={<td style={{ width: context?.state.widths[column.id] || 180, minWidth: context?.state.widths[column.id] || 180, maxWidth: context?.state.widths[column.id] || 180 }} className={`${cellClass} text-center align-middle`} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      {validId && context ? <CustomCell column={column} rowId={String(rowId)} value={context.state.values[String(rowId)]?.[column.id] ?? ""} canEdit={context.canEdit} onSave={context.setValue} onOptions={context.setOptions} />
        : <span title="This row has no stable ID" className="text-xs text-dark-text3">—</span>}
    </td>} />
  ))}{context?.productColumns.map(column => <td key={`product:${column.key}`} data-product-col={column.key} style={{ width: 130, minWidth: 130 }} className={`${cellClass} text-center align-middle`}>{style ? <ProductFieldCell styleNo={style} column={column} /> : <span className="text-xs text-dark-text3">—</span>}</td>)}{showsAddAtEnd(context) && <td aria-hidden="true" style={{ width: ADD_AT_END_WIDTH, minWidth: ADD_AT_END_WIDTH }} className={cellClass} />}{context?.masterFilter.bar && (validId || style) ? <MasterRowFilterMarker hide={context.masterFilter.active && ((validId && !context.masterFilter.matches(String(rowId))) || !context.masterFilter.matchesStyle(style))} /> : null}</>;
}

/** Sort the complete filtered dataset before paging, keeping native row rendering intact. */
function DataRows<T>({ rows, rowId, offset = 0, limit, children }: {
  rows: T[]; rowId: (row: T) => string | number; offset?: number; limit?: number; children: (row: T) => ReactNode;
}) {
  const context = useContext(Context);
  const sort = context?.sortable && context.state.columns.some(column => column.id === context.sort?.id) ? context.sort : null;
  const values = context?.state.values;
  const sorted = useMemo(() => sort ? [...rows].sort((left, right) => {
    const a = values?.[String(rowId(left))]?.[sort.id] ?? "";
    const b = values?.[String(rowId(right))]?.[sort.id] ?? "";
    if (!a || !b) return a ? -1 : b ? 1 : 0;
    const order = a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    return sort.direction === "asc" ? order : -order;
  }) : rows, [rows, rowId, sort, values]);
  return <>{sorted.slice(offset, limit === undefined ? undefined : offset + limit).map(children)}</>;
}

/** Opt-in for a complete, unpaginated list of native rows only. Keys and row props survive sorting. */
function Rows({ children }: { children: ReactNode }) {
  const context = useContext(Context);
  const sort = context?.sortable ? context.sort : null;
  const baseIndex = sort ? context?.baseColumns.findIndex(column => column.id === sort.id) ?? -1 : -1;
  const customValues = sort && baseIndex < 0 ? context?.state.values : undefined;
  const sorted = useMemo(() => {
    if (!sort) return children;
    const valueOf = (row: ReactNode): SortValue => {
      if (!isValidElement<{ children?: ReactNode }>(row) || row.type !== "tr") return null;
      const cells = Children.toArray(row.props.children).find(child => isValidElement(child) && child.type === Cells);
      if (!isValidElement<{ rowId?: string | number; sortValues?: SortValue[] }>(cells)) return null;
      return baseIndex >= 0 ? cells.props.sortValues?.[baseIndex] : customValues?.[String(cells.props.rowId)]?.[sort.id];
    };
    return Children.toArray(children).map((row, index) => ({ row, index, value: valueOf(row) })).sort((left, right) => {
      const a = left.value;
      const b = right.value;
      if (a == null || a === "") return b == null || b === "" ? left.index - right.index : 1;
      if (b == null || b === "") return -1;
      const comparison = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
      return (sort.direction === "asc" ? comparison : -comparison) || left.index - right.index;
    }).map(item => item.row);
  }, [children, sort, baseIndex, customValues]);
  return <>{sorted}</>;
}

/** A panel explicitly opts its spanning cell into the added visibility behavior. */
function Span({ children }: { children: ReactNode }) {
  const context = useContext(Context);
  if (!context) return <>{children}</>;
  const hidden = context.baseVisibility ? context.baseColumns.filter(column => context.state.hidden.includes(column.id)).length : 0;
  const extra = context.visibleColumns.length;
  if (!hidden && !extra) return <>{children}</>;
  return <>{Children.map(children, child => isValidElement<{ colSpan?: number }>(child) && child.type === "td"
    ? cloneElement(child, { colSpan: Math.max(1, (child.props.colSpan ?? 1) - hidden + extra) }) : child)}</>;
}

/** Append only to colgroups whose existing columns are left under native control. */
function Cols() {
  const context = useContext(Context);
  return <>{context?.visibleColumns.map(column => <col key={column.id} style={{ width: 180 }} />)}{context?.productColumns.map(column => <col key={`product:${column.key}`} style={{ width: 130 }} />)}</>;
}

/** Append beside an existing spanning cell; never rewrite its original span. */
function Spacer() {
  const context = useContext(Context);
  const count = context?.visibleColumns.length ?? 0;
  return count ? <td colSpan={count} aria-hidden="true" /> : null;
}

/** The choices of a pills, dropdown or radio column: chips to remove, a box to add (Enter, or commas for several). */
function ChoiceEditor({ options, onChange, disabled }: { options: string[]; onChange: (options: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const seen = new Set(options.map(option => option.toLowerCase()));
    const fresh = draft.split(",").map(item => item.trim()).filter(item => item && !seen.has(item.toLowerCase()) && Boolean(seen.add(item.toLowerCase())));
    if (fresh.length) onChange([...options, ...fresh]);
    setDraft("");
  };
  return <div className="space-y-2">
    {options.length > 0 && <div className="flex flex-wrap gap-1.5">
      {options.map(option => <span key={option} className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/10 py-0.5 pl-2.5 pr-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-200">
        {option}<button type="button" disabled={disabled} aria-label={`Remove ${option}`} onClick={() => onChange(options.filter(item => item !== option))} className="rounded-full p-0.5 hover:bg-indigo-500/20"><X size={11} /></button>
      </span>)}
    </div>}
    <div className="flex gap-2">
      {/* Blur adds too, so a choice typed just before pressing the form's button is not lost. */}
      <input value={draft} disabled={disabled} maxLength={120} aria-label="New choice" placeholder="Type a choice, Enter to add (commas for several)" className={field}
        onChange={event => setDraft(event.target.value)} onBlur={add} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
      <button type="button" disabled={disabled || !draft.trim()} className={`${action} !h-8 shrink-0`} onClick={add}>Add</button>
    </div>
  </div>;
}

function MasterToolbar({ native, onRenameNative, hideAdd = false, addButton = false, addHint }: {
  native?: FiltersColumnsConfig; onRenameNative?: (label: string, next: string) => void; hideAdd?: boolean;
  /** Also show "Add column" as its own button beside the Columns menu. */
  addButton?: boolean;
  /** A line under the Add column form's title, e.g. where the new column will show. */
  addHint?: string;
} = {}) {
  const context = useContext(Context);
  const [editor, setEditor] = useState<{ id?: string; label: string; type: PanelColumnType; options?: string[]; native?: boolean; emoji?: string; color?: string } | null>(null);
  const [appearancePicker, setAppearancePicker] = useState<"emoji" | "color" | null>(null);
  const [doomed, setDoomed] = useState<PanelCustomColumn | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  // The table's last header asks for the Add column form through the context.
  const addRequest = context?.addRequest ?? 0;
  useEffect(() => { if (addRequest) { setError(""); setAppearancePicker(null); setEditor({ label: "", type: "text", options: [] }); } }, [addRequest]);
  if (!context) return null;
  const columns = orderedColumns(context);
  const labelFor = (id: string, fallback: string) => context.columnStyles?.[id]?.label || fallback;
  const idFor = (label: string) => columns.find(column => labelFor(column.id, column.label) === label)?.id || label;
  return <>
    <FiltersColumnsDropdown config={(() => {
      const custom: FiltersColumnsConfig = {
        columns: columns.map(column => labelFor(column.id, column.label)),
        visibleColumns: columns.filter(column => !context.state.hidden.includes(column.id)).map(column => labelFor(column.id, column.label)),
        lockedColumns: columns.filter(column => !context.state.hidden.includes(column.id)).length === 1
          ? columns.filter(column => !context.state.hidden.includes(column.id)).map(column => labelFor(column.id, column.label)) : [],
        disabled: busy,
        onToggleColumn: label => { const id = idFor(label); context.setHidden(context.state.hidden.includes(id) ? context.state.hidden.filter(item => item !== id) : [...context.state.hidden, id]); },
        onShowAll: () => context.setHidden([]),
        onReset: context.reset,
        canConfigureColumn: label => !context.structureLocked && context.state.columns.some(column => column.id === idFor(label) && !column.inherited),
        canDeleteColumn: label => !context.structureLocked && !context.state.columns.find(column => column.id === idFor(label))?.inherited,
        onReorder: (source, target) => moveColumn(context, idFor(source), idFor(target)),
        columnOverrides: Object.fromEntries(columns.map(column => [labelFor(column.id, column.label), context.columnStyles?.[column.id] || {}])),
        onUpdateOverride: context.onColumnStyleChange ? (label, patch) => context.onColumnStyleChange?.(idFor(label), { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }) : undefined,
        onConfigureColumn: context.canEdit ? label => { const id = idFor(label), column = context.state.columns.find(item => item.id === id); setError(""); setEditor({ id, label, type: column?.type || "text", options: column?.options }); } : undefined,
        onDeleteColumn: context.canEdit ? label => { const id = idFor(label), custom = context.state.columns.find(column => column.id === id); if (custom) { setError(""); setDoomed(custom); } else context.setHidden([...new Set([...context.state.hidden, id])]); } : undefined,
        canAddColumn: !hideAdd && context.allowCustom && context.canEdit,
        onAddColumn: () => { setError(""); setAppearancePicker(null); setEditor({ label: "", type: "text" }); },
      };
      if (!native) return custom;
      const isNative = (label: string) => native.columns.includes(label) || Boolean(native.deletedColumns?.includes(label));
      return {
        ...custom, ...native,
        columns: [...native.columns, ...custom.columns],
        visibleColumns: [...native.columns.filter(label => Array.isArray(native.visibleColumns) ? native.visibleColumns.includes(label) : native.visibleColumns[label] !== false), ...(custom.visibleColumns as string[])],
        columnOverrides: { ...custom.columnOverrides, ...native.columnOverrides },
        onToggleColumn: label => isNative(label) ? native.onToggleColumn(label) : custom.onToggleColumn(label),
        onShowAll: () => { native.onShowAll?.(); custom.onShowAll?.(); },
        onReset: () => { native.onReset?.(); custom.onReset?.(); },
        onReorder: (source, target) => { if (isNative(source) && isNative(target)) native.onReorder?.(source, target); else if (!isNative(source) && !isNative(target)) custom.onReorder?.(source, target); },
        onUpdateOverride: (label, patch) => isNative(label) ? native.onUpdateOverride?.(label, patch) : custom.onUpdateOverride?.(label, patch),
        onConfigureColumn: label => { if (isNative(label)) { if (native.onConfigureColumn) native.onConfigureColumn(label); else if (onRenameNative) { setError(""); setEditor({ id: label, label, type: "text", native: true }); } } else custom.onConfigureColumn?.(label); },
        onDeleteColumn: label => isNative(label) ? native.onDeleteColumn?.(label) : custom.onDeleteColumn?.(label),
        canConfigureColumn: label => isNative(label) ? Boolean(onRenameNative || native.onConfigureColumn) && native.canConfigureColumn?.(label) !== false : Boolean(custom.onConfigureColumn) && custom.canConfigureColumn?.(label) !== false,
        canDeleteColumn: label => isNative(label) ? Boolean(native.onDeleteColumn) && native.canDeleteColumn?.(label) !== false : Boolean(custom.onDeleteColumn) && custom.canDeleteColumn?.(label) !== false,
        canAddColumn: custom.canAddColumn,
        onAddColumn: custom.onAddColumn,
      };
    })()} />
    {addButton && !hideAdd && context.allowCustom && context.canEdit && <button type="button" disabled={busy} title={addHint || "Add a column to this table"}
      onClick={() => { setError(""); setAppearancePicker(null); setEditor({ label: "", type: "text", options: [] }); }}
      className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-xs font-semibold text-dark-text transition-colors hover:border-dark-border2 focus-visible:ring-2 focus-visible:ring-dark-accent disabled:opacity-50">
      <Plus size={14} aria-hidden />Add column
    </button>}
    {editor && <Modal title={editor.id ? "Configure column" : "Add column"} width={editor.id ? 440 : 520} formDialog busy={busy} onClose={() => !busy && setEditor(null)}>
      <form className="space-y-4 p-5" onSubmit={async event => {
        event.preventDefault(); if (busy) return;
        const label = editor.label.trim();
        const existing = editor.id && !editor.native ? context.state.columns.find(column => column.id === editor.id) : undefined;
        if (!editor.id && (editor.type === "select" || editor.type === "radio") && !editor.options?.length) { setError(`Add at least one choice for a ${PANEL_COLUMN_TYPE_LABELS[editor.type].toLowerCase()} column`); return; }
        if (!label || (editor.native ? [...(native?.columns || []), ...columns.map(column => labelFor(column.id, column.label))].some(item => item !== editor.id && item.toLowerCase() === label.toLowerCase()) : columns.some(column => column.id !== editor.id && labelFor(column.id, column.label).toLowerCase() === label.toLowerCase()))) { setError("Enter a unique column name"); return; }
        setBusy(true); setError("");
        try {
          if (editor.native && editor.id) onRenameNative?.(editor.id, label);
          else if (!editor.id) {
            const created = await context.addColumn({ label, type: editor.type, options: hasChoices(editor.type) ? editor.options : undefined });
            if (!created) throw new Error("Could not create column");
            if (editor.emoji || editor.color) context.onColumnStyleChange?.(created.id, { emoji: editor.emoji, color: editor.color });
          }
          else if (existing) {
            await context.renameColumn(editor.id, label);
            if (hasChoices(existing.type) && !existing.inherited && editor.options && JSON.stringify(editor.options) !== JSON.stringify(existing.options)
              && !await context.setOptions(editor.id, editor.options)) throw new Error("The name was saved, but the choices could not be");
          }
          else context.onColumnStyleChange?.(editor.id, { label });
          setEditor(null);
        } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save column"); }
        finally { setBusy(false); }
      }}>
        <label className="block text-xs font-semibold">Column name<input required maxLength={120} className={`${field} mt-1`} value={editor.label} onChange={event => setEditor({ ...editor, label: event.target.value })} /></label>
        {!editor.id && addHint && <p className="!mt-0 text-[11px] leading-relaxed text-dark-text3">{addHint}</p>}
        {!editor.id && <div className="text-xs font-semibold"><div className="mb-1.5">Column type</div>
          <div role="radiogroup" aria-label="Column type" className="grid grid-cols-2 gap-2">
            {PANEL_COLUMN_TYPE_ORDER.map(value => {
              const Icon = TYPE_ICONS[value], on = editor.type === value;
              return <button key={value} type="button" role="radio" aria-checked={on} disabled={busy} onClick={() => { setError(""); setEditor({ ...editor, type: value }); }}
                className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-dark-accent ${on ? "border-indigo-500 bg-indigo-500/10" : "border-dark-border hover:border-dark-border2"}`}>
                <Icon size={15} aria-hidden className={`mt-0.5 shrink-0 ${on ? "text-indigo-600 dark:text-indigo-300" : "text-dark-text3"}`} />
                <span className="min-w-0"><span className="block text-xs font-semibold text-dark-text">{PANEL_COLUMN_TYPE_LABELS[value]}</span><span className="block text-[10px] font-normal leading-snug text-dark-text3">{PANEL_COLUMN_TYPE_HINTS[value]}</span></span>
              </button>;
            })}
          </div>
        </div>}
        {hasChoices(editor.type) && !editor.native && (!editor.id || context.state.columns.some(column => column.id === editor.id && !column.inherited)) && <div className="text-xs font-semibold">
          <div className="mb-1.5">Choices people can pick{editor.type === "dropdown" && <span className="ml-1 font-normal text-dark-text3">(optional: people can also add pills in the table)</span>}</div>
          <ChoiceEditor options={editor.options || []} disabled={busy} onChange={options => { setError(""); setEditor(current => current && { ...current, options }); }} />
          {editor.id && <p className="mt-1.5 text-[11px] font-normal text-dark-text3">Removing a choice clears it from the rows that had it.</p>}
        </div>}
        {!editor.id && context.onColumnStyleChange && <div className="space-y-2">
          <div className="text-xs font-semibold">Column appearance</div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy} aria-expanded={appearancePicker === "emoji"} className={action} onClick={() => setAppearancePicker(current => current === "emoji" ? null : "emoji")}>{editor.emoji || "Choose emoji"}</button>
            <button type="button" disabled={busy} aria-expanded={appearancePicker === "color"} className={`${action} inline-flex items-center gap-2`} onClick={() => setAppearancePicker(current => current === "color" ? null : "color")}><span aria-hidden className="h-4 w-4 rounded border border-dark-border" style={{ backgroundColor: editor.color || "transparent" }} />Choose color</button>
            {(editor.emoji || editor.color) && <button type="button" disabled={busy} className="text-xs text-dark-text3" onClick={() => { setEditor({ ...editor, emoji: undefined, color: undefined }); setAppearancePicker(null); }}>Clear</button>}
          </div>
          {appearancePicker === "emoji" && <EmojiLibraryPicker height={280} onSelect={emoji => { setEditor({ ...editor, emoji }); setAppearancePicker(null); }} />}
          {appearancePicker === "color" && <DraggableColorPicker value={editor.color || "#6366F1"} onChange={color => setEditor({ ...editor, color })} />}
          <div className="rounded-md border border-dark-border px-3 py-2 text-xs" style={editor.color ? { backgroundColor: `${editor.color}25`, color: editor.color } : undefined}>{editor.emoji && <span className="mr-1.5"><ColumnHeaderEmoji emoji={editor.emoji} /></span>}{editor.label.trim() || "Column preview"}</div>
        </div>}
        {(error || context.persistenceError) && <p role="alert" className="text-xs text-red-600">{error || context.persistenceError}</p>}
        <div className="flex justify-end gap-2"><button type="button" disabled={busy} className={action} onClick={() => setEditor(null)}>Cancel</button><button disabled={busy} className="btn-primary">{busy ? "Saving..." : editor.id ? "Save changes" : "Add column"}</button></div>
      </form>
    </Modal>}
    <DeleteColumnDialog open={Boolean(doomed)} label={doomed?.label || ""} surface="this table" restorable={false} busy={busy} canConfirm={context.canEdit} error={error || context.persistenceError || undefined} onCancel={() => !busy && setDoomed(null)} onConfirm={async () => { if (!doomed || busy) return; setBusy(true); try { if (await context.removeColumn(doomed.id)) setDoomed(null); } finally { setBusy(false); } }} />
    {context.persistenceError && !editor && !doomed && <span role="alert" className="text-xs text-red-600">{context.persistenceError}</span>}
  </>;
}

function Toolbar({ hideAdd = false }: { hideAdd?: boolean } = {}) {
  const context = useContext(Context);
  if (!context) return null;
  const canAdd = !hideAdd && context.allowCustom && context.canEdit;
  const hasManager = (context.baseVisibility && context.baseColumns.length > 0) || (context.allowCustom && context.state.columns.length > 0);
  if (!canAdd && !hasManager && !context.persistenceError) return null;
  return <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
    <MasterToolbar hideAdd={hideAdd} />
  </div>;
}

/** Same three-type popover as Pic Bank's Add column. */
function AddColumn() {
  const context = useContext(Context)!;
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [type, setType] = useState<PanelColumnType>("dropdown");
  const [busy, setBusy] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = () => { if (busy) return; setOpen(false); anchor.current?.focus(); };
  const valid = Boolean(label.trim());
  return <>
    <button ref={anchor} type="button" onClick={() => setOpen(value => !value)} aria-haspopup="dialog" aria-expanded={open}
      className="cursor-pointer rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-dark-accent">
      <ColumnPill label="Add column" tone="emerald" icon={<Plus size={12} />} />
    </button>
    {open && <AnchoredPopover anchorRef={anchor} width={288} onClose={close} className="rounded-md border border-dark-border2 bg-dark-bg2 p-3 shadow-xl">
      <form role="dialog" aria-label="Add column" className="space-y-3" onSubmit={async event => {
        event.preventDefault();
        if (!valid || busy) return;
        setBusy(true);
        const created = await context.addColumn({ label, type });
        setBusy(false);
        if (created) { setLabel(""); setOpen(false); anchor.current?.focus(); }
      }}>
        <label className="block text-xs font-semibold text-dark-text2">Column name<input autoFocus required maxLength={120} value={label} disabled={busy} onChange={event => setLabel(event.target.value)} className={`${field} mt-1`} /></label>
        <div className="text-xs font-semibold text-dark-text2"><div className="mb-1">Type</div><CustomDropdown ariaLabel="Column type" value={type} disabled={busy} onChange={value => setType(value as PanelColumnType)} options={[{ value: "dropdown", label: "Dropdown" }, { value: "text", label: "Text" }, { value: "number", label: "Number" }, { value: "date", label: "Date" }]} className="w-full" portal matchTriggerWidth /></div>
        {context.persistenceError && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{context.persistenceError}</p>}
        <button type="submit" disabled={!valid || busy} className={`${action} w-full`}>{busy ? "Creating…" : "Create column"}</button>
      </form>
    </AnchoredPopover>}
  </>;
}

/** Same Show/Hide list as Pic Bank: drag the grip to reorder, switch to hide, trash to delete a custom column. */


function CustomHeader({ column }: { column: PanelCustomColumn }) {
  const context = useContext(Context)!;
  const canManage = context.canEdit && !column.inherited && !context.structureLocked;
  // On a page that follows Master Template (Products), the column can be hidden here but only deleted on Master Template.
  const hideOnly = Boolean(column.inherited || context.structureLocked);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteAnchor = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); anchor.current?.focus(); };
  if (context.renderCustomHeader) return <>{context.renderCustomHeader({
    column, canEdit: canManage, sort: context.sort?.id === column.id ? context.sort.direction : null,
    onSort: context.sortable ? direction => context.setSort(direction ? { id: column.id, direction } : null) : undefined,
    onRename: label => context.renameColumn(column.id, label),
    onDelete: async () => {
      if (!await context.removeColumn(column.id)) throw new Error("Could not delete column. Please try again.");
      if (context.sort?.id === column.id) context.setSort(null);
    },
  })}</>;
  const title = <span className="min-w-0 truncate" title={column.label}>{column.label}</span>;
  // The same controls as a built-in header: palette, the name (press to sort) with its arrow, then the column's menu.
  const sorted = context.serverSort ? (context.serverSort.id === column.id ? context.serverSort.direction : null)
    : context.sortable ? (context.sort?.id === column.id ? context.sort.direction : null) : undefined;
  const SortIcon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;
  const changeColor = context.onColumnStyleChange;
  const color = context.columnStyles?.[column.id]?.color;
  const pickColor = (next: string | undefined) => changeColor?.(column.id, { color: next });
  return <>
    {changeColor && <button ref={paletteAnchor} data-column-own-palette type="button" className="tc-seg" aria-label={`Change the colour of ${column.label} values`} title={`Change the colour of ${column.label} values`}
      aria-haspopup="dialog" aria-expanded={paletteOpen} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); setPaletteOpen(value => !value); }}><Palette size={10} aria-hidden /></button>}
    {sorted !== undefined
      ? <button type="button" className="pc-sort-btn" aria-label={`Sort by ${column.label}${sorted ? `, now ${sorted === "asc" ? "ascending" : "descending"}` : ""}`} title={`Sort by ${column.label.toLowerCase()}`}
          onClick={() => context.serverSort ? context.sortByServer(column.id) : context.toggleSort(column.id)}>{title}<SortIcon size={10} className="shrink-0" aria-hidden="true" /></button>
      : title}
    {(canManage || hideOnly) && <button ref={anchor} type="button" onClick={() => setOpen(value => !value)} aria-label={`Manage ${column.label} column`} aria-haspopup="dialog" aria-expanded={open} className="inline-flex shrink-0 items-center rounded-md opacity-70 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-dark-accent">
      <MoreHorizontal size={12} aria-hidden="true" />
    </button>}
    {paletteOpen && <AnchoredPopover anchorRef={paletteAnchor} width={232} onClose={() => { setPaletteOpen(false); paletteAnchor.current?.focus(); }} className="rounded-md border border-dark-border2 bg-dark-bg2 p-3 shadow-xl">
      <div role="dialog" aria-label={`Colour of ${column.label} values`} className="space-y-2.5 text-xs normal-case tracking-normal text-dark-text">
        <div className="font-semibold">Colour of the values</div>
        <div className="flex flex-wrap gap-1.5">
          {VALUE_COLORS.map(item => <button key={item.value} type="button" aria-label={item.label} title={item.label} aria-pressed={color === item.value} onClick={() => pickColor(item.value)}
            className={`h-6 w-6 cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-dark-accent ${color === item.value ? "ring-2 ring-dark-text ring-offset-2 ring-offset-dark-bg2" : ""}`} style={{ backgroundColor: item.value }} />)}
          <label title="Pick any colour" className="relative grid h-6 w-6 cursor-pointer place-items-center rounded-md text-white" style={{ background: "conic-gradient(#ef4444, #f59e0b, #22c55e, #06b6d4, #6366f1, #d946ef, #ef4444)" }}>
            <Plus size={12} strokeWidth={3} aria-hidden />
            <input type="color" aria-label="Any colour" value={color || "#6366f1"} onChange={event => pickColor(event.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
          </label>
        </div>
        <button type="button" disabled={!color} className={`${action} !h-8 w-full`} onClick={() => pickColor(undefined)}>No colour</button>
        <p className="text-[11px] font-normal leading-relaxed text-dark-text3">Colours this column's text for you. The header's colour is set for every column in Customize.</p>
      </div>
    </AnchoredPopover>}
    {open && <AnchoredPopover anchorRef={anchor} width={280} onClose={close} className="rounded-md border border-dark-border2 bg-dark-bg2 p-3 shadow-xl">
      <div role="dialog" aria-label={`Manage ${column.label}`} className="space-y-2 text-xs normal-case tracking-normal text-dark-text">
        {canManage && <button autoFocus type="button" className={`${action} w-full !text-rose-600 dark:!text-rose-400`} onClick={() => { setOpen(false); setConfirm(true); }}>Delete column</button>}
        {hideOnly && <>
          <button autoFocus type="button" className={`${action} w-full`} onClick={() => { context.setHidden([...new Set([...context.state.hidden, column.id])]); close(); }}>Hide column for me</button>
          <p className="text-[11px] leading-relaxed text-dark-text3">This column comes from Master Template and shows on every linked page. To rename or delete it for everyone, use the Columns menu on Master Template. Bring a hidden column back from the Columns menu.</p>
        </>}
      </div>
    </AnchoredPopover>}
    <DeleteColumnDialog open={confirm} label={column.label} surface="this table" restorable={false} busy={deleting} canConfirm={canManage}
      onConfirm={async () => { setDeleting(true); await context.removeColumn(column.id); setDeleting(false); setConfirm(false); }}
      onCancel={() => { if (!deleting) setConfirm(false); }} />
  </>;
}

/** Pic Bank's own editors: text with inline pencil, searchable dropdown that adds/removes options, month/year date picker. */
export const CustomCell = memo(function CustomCell({ column, rowId, value, canEdit, onSave, onOptions }: {
  column: PanelCustomColumn; rowId: string; value: string; canEdit: boolean;
  onSave: (rowId: string, columnId: string, value: string) => Promise<void>;
  onOptions: (columnId: string, options: string[]) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (next: string) => {
    if (busy || next === value) return;
    setBusy(true); setError("");
    try { await onSave(rowId, column.id, next); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save"); }
    finally { setBusy(false); }
  };
  if (column.type === "text") return <InlineAssetText value={value} label={column.label} canEdit={canEdit} onSave={next => onSave(rowId, column.id, next)} align="center" />;
  if (column.type === "number") return <NumberCell value={value} label={column.label} canEdit={canEdit} onSave={next => onSave(rowId, column.id, next)} />;
  if (column.type === "checkbox" || column.type === "toggle") {
    const on = value === "true";
    return <div className="flex justify-center">{column.type === "checkbox"
      ? <input type="checkbox" checked={on} disabled={!canEdit || busy} aria-label={column.label} onChange={() => { void save(on ? "" : "true"); }} className="h-4 w-4 cursor-pointer accent-indigo-600 disabled:cursor-default" />
      : <button type="button" role="switch" aria-checked={on} aria-label={column.label} disabled={!canEdit || busy} onClick={() => { void save(on ? "" : "true"); }}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? "bg-indigo-600" : "bg-dark-border"}`}>
          <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${on ? "translate-x-[18px]" : "translate-x-0.5"}`} />
        </button>}</div>;
  }
  if (column.type === "select") return <select value={value} disabled={!canEdit || busy} aria-label={column.label} onChange={event => { void save(event.target.value); }}
    className="h-8 w-full min-w-0 rounded-md border border-dark-border bg-dark-bg2 px-2 text-xs text-dark-text focus:border-indigo-500 focus:outline-none disabled:opacity-60">
    <option value="">—</option>
    {column.options.map(option => <option key={option} value={option}>{option}</option>)}
  </select>;
  if (column.type === "radio") return <div role="radiogroup" aria-label={column.label} className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
    {column.options.length === 0 && <span className="text-xs text-dark-text3">—</span>}
    {column.options.map(option => <label key={option} className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap text-xs text-dark-text">
      {/* Clicking the picked one again clears it. */}
      <input type="radio" name={`${column.id}:${rowId}`} checked={value === option} disabled={!canEdit || busy} onChange={() => { void save(option); }} onClick={() => { if (value === option) void save(""); }} className="h-3.5 w-3.5 shrink-0 accent-indigo-600" />{option}
    </label>)}
  </div>;
  if (!canEdit) return <span className="block truncate text-center text-xs text-dark-text" title={value}>{value || "—"}</span>;
  const choices = column.options.map(option => ({ value: option, label: option, removable: !column.inherited }));
  return <div className="min-w-0">
    {column.type === "date" ? <DateField portal value={value} disabled={busy} onChange={next => { void save(next); }} /> :
      <AddableCombo portal preferCreateOnEnter value={value} options={[{ value: "", label: "Clear value", removable: false }, ...choices]} triggerClass={`${ASSET_FIELD_CONTROL} !h-8 !text-[11px]`} disabled={busy}
        placeholder={column.inherited ? "Select…" : "Select or add…"} searchPlaceholder={`Search ${column.label.toLowerCase()}…`} onChange={next => { void save(next); }}
        onCreate={column.inherited ? undefined : async typed => {
          const next = typed.trim();
          if (!next) return null;
          if (column.options.includes(next)) return next;
          return await onOptions(column.id, [...column.options, next]) ? next : null;
        }}
        onDelete={column.inherited ? undefined : choice => onOptions(column.id, column.options.filter(option => option !== choice.value))} />}
    {error && <p role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{error}</p>}
  </div>;
});

/** The Add column pill alone, for placing inside a Columns menu (renders nothing without edit rights). */
function AddColumnInMenu() {
  const context = useContext(Context);
  return context && context.allowCustom && context.canEdit ? <AddColumn /> : null;
}

/** A custom Number column cell: type a number, Enter or click away saves; Escape cancels. */
function NumberCell({ value, label, canEdit, onSave }: { value: string; label: string; canEdit: boolean; onSave: (next: string) => Promise<void> }) {
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setDraft(value), [value]);
  if (!canEdit) return <span className="block text-center text-xs tabular-nums text-dark-text">{value ? Number(value).toLocaleString() : "—"}</span>;
  const commit = async () => {
    const next = draft.trim().replace(/,/g, "");
    if (next === value) return;
    if (next && !Number.isFinite(Number(next))) { setError("Enter a number"); return; }
    setBusy(true); setError("");
    try { await onSave(next); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save"); setDraft(value); }
    finally { setBusy(false); }
  };
  return <div className="min-w-0">
    <input type="text" inputMode="decimal" value={draft} disabled={busy} aria-label={label} placeholder="—"
      onChange={event => { setDraft(event.target.value); setError(""); }} onBlur={() => void commit()}
      onKeyDown={event => { if (event.key === "Enter") (event.target as HTMLInputElement).blur(); if (event.key === "Escape") { setDraft(value); setError(""); } }}
      className={`h-8 w-full rounded-md border bg-transparent px-2 text-center text-xs tabular-nums text-dark-text focus:outline-none focus:ring-2 focus:ring-indigo-500/30 ${error ? "border-rose-500" : "border-transparent hover:border-dark-border focus:border-indigo-500"}`} />
    {error && <p role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{error}</p>}
  </div>;
}

/** For editors outside the table (e.g. the Master design panel) that manage the same custom columns. */
export function usePanelColumnsContext() { return useContext(Context); }

export const PanelColumnControls = { Provider, Pinned, Toolbar, AddColumn: AddColumnInMenu, MasterToolbar, Headers, Cells, Cols, Spacer, Span, Rows, DataRows };
