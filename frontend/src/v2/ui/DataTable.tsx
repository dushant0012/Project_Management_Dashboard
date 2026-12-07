import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ExpandedState,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronRight, ExternalLink, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { FieldDef, FieldValue, PageLook, TreeRow } from "../types";
import { colorPill, headerStyleFor } from "./look";
import { HeaderTools, passesFilter, ValueColor, type ColumnFilter } from "./columnTools";
import type { ColumnLook } from "../types";
import { Delta } from "./Delta";
import { compareValues, formatValue, isNumeric } from "./format";
import { Pill } from "./StatusBadge";

export interface ExtraColumn {
  id: string;
  header: string;
  render: (row: TreeRow) => ReactNode;
  sortValue?: (row: TreeRow) => FieldValue;
}

interface Props {
  rows: TreeRow[];
  fields: FieldDef[];
  /** Columns shown before the field columns (e.g. the audit status). */
  extraColumns?: ExtraColumn[];
  nameLabel?: string;
  /** Where a row's name links to (e.g. the page it is about). */
  rowHref?: (row: TreeRow) => string | undefined;
  columnVisibility: VisibilityState;
  totals?: Record<string, FieldValue>;
  initialSort?: SortingState;
  activeRowId?: string | null;
  onRowClick?: (row: TreeRow) => void;
  /** Change this to collapse/expand everything from outside. */
  expandAll?: boolean;
  /** Show the change against `row.prev` under numeric cells. */
  showChange?: boolean;
  /** Number columns people can change in place (e.g. prices). `pending` shows a change not pushed yet. */
  editable?: Record<string, { onEdit: (row: TreeRow, value: number) => void; pending?: (row: TreeRow) => number | undefined }>;
  /** Page-specific cells for some fields (e.g. a sales bar). */
  renderers?: Record<string, (row: TreeRow) => ReactNode>;
  /** Sorting done by the server (big pages): the table shows it and reports clicks. */
  sorting?: SortingState;
  onSortingChange?: (s: SortingState) => void;
  /** Names, colours, column order and density the team chose in Customize. */
  look?: PageLook;
  pinnedColumns?: string[];
  /** Called with the rows in the order they are shown (for the pop-up's previous/next). */
  onOrderChange?: (rows: TreeRow[]) => void;
  empty?: ReactNode;
  /** Rename / colour a column from its header (saved for everyone on the page). */
  onColumnLook?: (key: string, patch: ColumnLook) => Promise<unknown>;
  /** Show the filter button on each column header. Default on. */
  filterable?: boolean;
  /** Filters kept by the page (sent to the server so they cover every row). Without these the table filters the rows it has. */
  filters?: Record<string, ColumnFilter>;
  onFiltersChange?: (filters: Record<string, ColumnFilter>) => void;
}

const blank = (v: FieldValue) => (v === null || v === "" ? undefined : v);

/** Colours for common status words, until the team picks their own in Customize. */
const STATUS_DEFAULTS: Record<string, string> = {
  active: "#16a34a",
  published: "#16a34a",
  live: "#16a34a",
  draft: "#d97706",
  unpublished: "#64748b",
  archived: "#64748b",
  unlisted: "#64748b",
};

function Cell({ field, value, colors, look }: { field: FieldDef; value: FieldValue; colors?: Record<string, string>; look?: ColumnLook }) {
  if (field.type === "status") {
    const color = colors?.[String(value ?? "").trim().toLowerCase()] ?? STATUS_DEFAULTS[String(value ?? "").trim().toLowerCase()];
    if (color && value) return <span className="inline-flex whitespace-nowrap rounded-md px-1.5 py-0.5 text-[13px] font-semibold" style={colorPill(color)}>{String(value)}</span>;
    return <Pill>{String(value ?? "")}</Pill>;
  }
  if (field.type === "image") {
    return value ? <img src={String(value)} alt="" loading="lazy" className="h-12 w-9 rounded object-cover object-top ring-1 ring-dark-border" /> : <span className="text-dark-text3">–</span>;
  }
  if (value === null || value === undefined || value === "") return <>{formatValue(field.type, value)}</>;
  return <ValueColor look={look}>{formatValue(field.type, value)}</ValueColor>;
}

/** The one table every v2 template uses. */
export function DataTable({ rows, fields, extraColumns = [], nameLabel = "Name", rowHref, columnVisibility, totals, initialSort = [], activeRowId, onRowClick, expandAll, onOrderChange, showChange, look, sorting: serverSorting, onSortingChange, editable, renderers, empty, pinnedColumns, onColumnLook, filterable = true, filters: pageFilters, onFiltersChange }: Props) {
  const [sorting, setSorting] = useState<SortingState>(initialSort);
  const [ownFilters, setOwnFilters] = useState<Record<string, ColumnFilter>>({});
  const filters = pageFilters ?? ownFilters;
  const setFilters = (next: Record<string, ColumnFilter>) => (onFiltersChange ? onFiltersChange(next) : setOwnFilters(next));
  const setFilter = (id: string, f: ColumnFilter | undefined) => {
    const next = { ...filters };
    if (f) next[id] = f;
    else delete next[id];
    setFilters(next);
  };
  // Column filters work on the rows already loaded (a parent stays when one of its children matches).
  const shownRows = useMemo(() => {
    const ids = Object.keys(filters);
    if (!ids.length) return rows;
    const match = (r: TreeRow): boolean => ids.every((id) => passesFilter(id === "name" ? r.title : r.fields[id], filters[id]));
    const keep = (r: TreeRow): TreeRow | null => {
      if (match(r)) return r;
      const kids = r.children.map(keep).filter((x): x is TreeRow => x !== null);
      return kids.length ? { ...r, children: kids } : null;
    };
    return rows.map(keep).filter((x): x is TreeRow => x !== null);
  }, [rows, filters]);
  const [zoom, setZoom] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ExpandedState>({});

  useEffect(() => {
    if (expandAll !== undefined) setExpanded(expandAll ? true : {});
  }, [expandAll]);

  const columns = useMemo<ColumnDef<TreeRow>[]>(() => {
    const name: ColumnDef<TreeRow> = {
      id: "name",
      header: look?.columns?.name?.label || nameLabel,
      accessorFn: (r) => r.title,
      sortUndefined: "last",
      cell: ({ row }) => {
        const r = row.original;
        return (
          <div className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: row.depth * 22 }}>
            {row.getCanExpand() ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  row.toggleExpanded();
                }}
                className="-ml-1 shrink-0 rounded p-0.5 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"
                aria-label={row.getIsExpanded() ? "Collapse" : "Expand"}
              >
                <ChevronRight size={15} className={`transition-transform ${row.getIsExpanded() ? "rotate-90" : ""}`} />
              </button>
            ) : (
              <span className="w-[18px] shrink-0" />
            )}
            {typeof r.fields.image === "string" && r.fields.image && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoom(String(r.fields.image));
                }}
                className="shrink-0"
                title="See the photo bigger"
              >
                <img src={r.fields.image} alt="" loading="lazy" className="h-14 w-10 rounded-md object-cover object-top shadow-sm ring-1 ring-dark-border transition-transform hover:scale-105" />
              </button>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-1">
                {rowHref?.(r) ? (
                  <a href={rowHref(r)} onClick={(e) => e.stopPropagation()} className="truncate font-medium text-dark-text hover:text-dark-accent hover:underline" title={`Open ${r.title}`}>{r.title} ↗</a>
                ) : (
                  <span className="truncate font-medium text-dark-text">{r.title}</span>
                )}
                {r.detail?.admin_url && (
                  <a href={r.detail.admin_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="shrink-0 rounded p-0.5 text-dark-text3 hover:bg-dark-bg3 hover:text-indigo-500" title="Open in Shopify admin">
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>
              {r.subtitle && <div className="truncate text-[13px] text-dark-text3">{r.subtitle}</div>}
            </div>
          </div>
        );
      },
    };
    const extras: ColumnDef<TreeRow>[] = extraColumns.map((c) => ({
      id: c.id,
      header: look?.columns?.[c.id]?.label || c.header,
      accessorFn: (r) => blank(c.sortValue?.(r) ?? null),
      sortUndefined: "last",
      enableSorting: Boolean(c.sortValue),
      cell: ({ row }) => c.render(row.original),
    }));
    const fieldCols: ColumnDef<TreeRow>[] = fields
      .filter((f) => f.key !== "name")
      .map((f) => ({
        id: f.key,
        header: look?.columns?.[f.key]?.label || f.label,
        accessorFn: (r) => blank(r.fields[f.key]),
        sortUndefined: "last",
        sortingFn: (a, b, id) => compareValues(a.getValue(id), b.getValue(id)),
        sortDescFirst: isNumeric(f.type),
        meta: { field: f },
        cell: ({ row }) =>
          renderers?.[f.key] ? (
            renderers[f.key](row.original)
          ) : editable?.[f.key] ? (
            <EditableNumber field={f} row={row.original} value={row.original.fields[f.key]} edit={editable[f.key]} />
          ) : showChange && isNumeric(f.type) && row.original.prev ? (
            <div className="flex flex-col items-end leading-tight">
              <Cell field={f} value={row.original.fields[f.key]} colors={look?.columns?.[f.key]?.values} look={look?.columns?.[f.key]} />
              <Delta fieldKey={f.key} type={f.type} now={row.original.fields[f.key]} prev={row.original.prev[f.key]} compact />
            </div>
          ) : (
            <Cell field={f} value={row.original.fields[f.key]} colors={look?.columns?.[f.key]?.values} look={look?.columns?.[f.key]} />
          ),
      }));
    return [name, ...extras, ...fieldCols];
  }, [fields, extraColumns, nameLabel, rowHref, showChange, look, editable, renderers]);

  // The name column stays first; the rest follow the team's order, new columns at the end.
  const columnOrder = useMemo(() => {
    const ids = columns.map((c) => c.id as string);
    const chosen = (look?.order ?? []).filter((id) => ids.includes(id) && id !== "name");
    const base = ["name", ...chosen, ...ids.filter((id) => id !== "name" && !chosen.includes(id))];
    const pins = (pinnedColumns ?? ["name"]).filter(id => ids.includes(id));
    return [...pins, ...base.filter(id => !pins.includes(id))];
  }, [columns, look?.order, pinnedColumns]);
  const visiblePins = (pinnedColumns ?? ["name"]).filter(id => columnOrder.includes(id) && columnVisibility[id] !== false).slice(0, 2);
  const pinStyle = (id: string) => {
    const at = visiblePins.indexOf(id);
    if (at < 0) return undefined;
    const width = id === "name" ? 260 : 180;
    const left = visiblePins.slice(0, at).reduce((sum, key) => sum + (key === "name" ? 260 : 180), 0);
    return { position: "sticky" as const, left, width, minWidth: width, maxWidth: width, zIndex: 2 };
  };
  const cellY = look?.rowHeight === "compact" ? "py-1" : look?.rowHeight === "roomy" ? "py-3.5" : "py-2";

  const table = useReactTable({
    data: shownRows,
    columns,
    state: { sorting: serverSorting ?? sorting, expanded, columnVisibility, columnOrder },
    onSortingChange: (updater) => {
      const next = typeof updater === "function" ? updater(serverSorting ?? sorting) : updater;
      if (onSortingChange) onSortingChange(next);
      else setSorting(next);
    },
    manualSorting: Boolean(onSortingChange),
    onExpandedChange: setExpanded,
    getSubRows: (r) => (r.children.length ? r.children : undefined),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
  });

  const visibleRows = table.getRowModel().rows;
  useEffect(() => {
    onOrderChange?.(visibleRows.map((r) => r.original));
  }, [visibleRows, onOrderChange]);
  const fieldOf = (id: string) => (table.getColumn(id)?.columnDef.meta as { field?: FieldDef } | undefined)?.field;

  return (
    <>
    {zoom &&
      createPortal(
        <div className="fixed inset-0 z-[10060] grid place-items-center bg-black/80 p-6" onClick={() => setZoom(null)} role="dialog" aria-label="Photo">
          <button type="button" className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" aria-label="Close">
            <X size={20} />
          </button>
          <img src={zoom} alt="" className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
        </div>,
        document.body,
      )}
    <div className="overflow-auto rounded-xl border border-dark-border bg-dark-bg2" style={{ maxHeight: "calc(100vh - 290px)", minHeight: 240 }}>
      <table className="w-full border-separate border-spacing-0 text-[15px]">
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((h, i) => {
                const field = fieldOf(h.column.id);
                const right = field && isNumeric(field.type);
                const sorted = h.column.getIsSorted();
                const colLook = look?.columns?.[h.column.id];
                return (
                  <th
                    key={h.id}
                      data-v2-pinned={visiblePins.includes(h.column.id) || undefined}
                    title={field?.description || undefined}
                    style={{ ...headerStyleFor(colLook?.color, look?.headerStyle), ...pinStyle(h.column.id), zIndex: visiblePins.includes(h.column.id) ? 20 : 10 }}
                    className={`sticky top-0 z-10 whitespace-nowrap border-b border-dark-border bg-dark-bg2 px-3 py-2.5 text-[13px] font-semibold tracking-wide text-dark-text3 ${look?.headerCase === "normal" ? "" : "uppercase"} ${
                      right ? "text-right" : "text-left"
                    } ${h.column.id === "name" ? "min-w-[260px]" : ""}`}
                  >
                    <span className="v2-header-pill inline-flex items-center gap-1" style={colLook?.color ? { "--ml-header": colLook.color } as CSSProperties : undefined}>{h.column.getCanSort() ? (
                      <button type="button" onClick={h.column.getToggleSortingHandler()} className={`inline-flex items-center gap-1 hover:text-dark-text ${sorted ? "text-dark-text" : ""}`}>
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        {sorted === "asc" && <ArrowUp size={12} />}
                        {sorted === "desc" && <ArrowDown size={12} />}
                      </button>
                    ) : (
                      flexRender(h.column.columnDef.header, h.getContext())
                    )}
                    {(field || h.column.id === "name") && (onColumnLook || filterable) && (
                      <HeaderTools
                        field={field ?? { key: "name", label: nameLabel, type: "text", summary: "none", description: "" }}
                        label={String(look?.columns?.[h.column.id]?.label || (field ? field.label : nameLabel))}
                        look={colLook}
                        filter={filters[h.column.id]}
                        onLook={onColumnLook ? (patch) => onColumnLook(h.column.id, patch) : undefined}
                        onFilter={filterable ? (f) => setFilter(h.column.id, f) : undefined}
                      />
                    )}</span>
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {visibleRows.length === 0 && (
            <tr>
              <td colSpan={table.getVisibleLeafColumns().length} className="px-3 py-16 text-center text-[15px] text-dark-text3">
                {Object.keys(filters).length ? (
                  <>No rows match the column filters. <button type="button" onClick={() => setFilters({})} className="font-medium text-dark-accent underline">Clear filters</button></>
                ) : (empty ?? "Nothing to show")}
              </td>
            </tr>
          )}
          {visibleRows.map((row) => {
            const active = row.original.id === activeRowId;
            return (
              <tr
                key={row.id}
                data-v2-active={active || undefined}
                onClick={() => onRowClick?.(row.original)}
                className={`group cursor-pointer ${active ? "bg-dark-accent/10" : row.depth > 0 ? "bg-dark-bg/40 hover:bg-dark-bg3/70" : "hover:bg-dark-bg3/70"}`}
              >
                {row.getVisibleCells().map((cell, i) => {
                  const field = fieldOf(cell.column.id);
                  const right = field && isNumeric(field.type);
                  return (
                    <td
                      key={cell.id}
                      data-v2-pinned={visiblePins.includes(cell.column.id) || undefined}
                      style={pinStyle(cell.column.id)}
                      className={`border-b border-dark-border/70 px-3 ${cellY} text-dark-text2 ${right ? "text-right tabular-nums" : ""} ${
                        visiblePins.includes(cell.column.id) ? `sticky z-[1] overflow-hidden ${active ? "bg-dark-accent/10" : "bg-dark-bg2 group-hover:bg-dark-bg3"}` : "whitespace-nowrap"
                      }`}
                    >
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
        {totals && visibleRows.length > 0 && (
          <tfoot>
            <tr>
              {table.getVisibleLeafColumns().map((col, i) => {
                const field = fieldOf(col.id);
                return (
                  <td
                    key={col.id}
                    style={pinStyle(col.id)}
                    className={`sticky bottom-0 border-t border-dark-border bg-dark-bg3 px-3 py-2.5 text-[15px] font-semibold text-dark-text ${
                      field && isNumeric(field.type) ? "text-right tabular-nums" : ""
                    } ${visiblePins.includes(col.id) ? "z-20" : "z-10"}`}
                  >
                    {i === 0 ? "Total" : field && totals[field.key] !== undefined ? formatValue(field.type, totals[field.key]) : ""}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
    </>
  );
}

/** A number cell you click to change. A change waiting to be pushed shows in amber with the old value. */
function EditableNumber({ field, row, value, edit }: { field: FieldDef; row: TreeRow; value: FieldValue; edit: { onEdit: (row: TreeRow, value: number) => void; pending?: (row: TreeRow) => number | undefined } }) {
  const [editing, setEditing] = useState(false);
  const pending = edit.pending?.(row);
  const shown = pending ?? value;
  const [draft, setDraft] = useState("");
  if (editing) {
    const commit = () => {
      const n = Number(draft.replace(/[$,\s]/g, ""));
      if (draft.trim() !== "" && Number.isFinite(n) && n !== shown) edit.onEdit(row, n);
      setEditing(false);
    };
    return (
      <input
        autoFocus
        value={draft}
        onFocus={(e) => e.target.select()}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setEditing(false);
        }}
        className="h-7 w-20 rounded border border-indigo-400 bg-dark-bg px-1.5 text-right text-[15px] tabular-nums text-dark-text outline-none"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setDraft(typeof shown === "number" ? String(shown) : "");
        setEditing(true);
      }}
      className={`rounded px-1 tabular-nums hover:bg-indigo-500/10 hover:ring-1 hover:ring-indigo-400/50 ${pending !== undefined ? "bg-amber-500/15 font-semibold text-amber-700 dark:text-amber-300" : ""}`}
      title={pending !== undefined ? `Waiting to push. Was ${formatValue(field.type, value)}.` : "Click to change"}
    >
      {formatValue(field.type, shown)}
    </button>
  );
}
