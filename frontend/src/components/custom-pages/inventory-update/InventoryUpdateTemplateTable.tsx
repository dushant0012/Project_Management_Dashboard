import { ExternalLink } from "lucide-react";
import ColumnPill from "../../ColumnPill";
import { CustomDataTable } from "../CustomDataTable";

type Row = Record<string, string>;
export type InventoryTemplateSummary = { records: number; styles: number | null; latest_recorded_date: string | null };
const key = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, "");

export function InventoryUpdateTemplateSummary({ summary }: { summary: InventoryTemplateSummary }) {
  return <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/25 bg-indigo-500/5 px-4 py-3 text-xs">
    <div className="flex flex-wrap items-center gap-3">
      <ColumnPill label="Recorded history" tone="indigo" />
      {summary.styles !== null && <span><strong>{summary.styles.toLocaleString()}</strong> styles</span>}
      <span><strong>{summary.records.toLocaleString()}</strong> source records</span>
    </div>
    <span className="text-dark-text3">Latest recorded date: <strong className="text-dark-text">{summary.latest_recorded_date || "Unavailable"}</strong></span>
  </div>;
}

/** Uses only the selected source's real columns and row identities. */
export function InventoryUpdateTemplateTable({ rows, headers, visibleColumns, storageKey, sortCol, sortDir, onSort, onColumnOrderChange, onOpen, loading, columnOverrides, pinnedColumns }: {
  rows: Row[]; headers: string[]; visibleColumns: Record<string, boolean>; storageKey: string;
  sortCol?: string; sortDir: "asc" | "desc"; onSort?: (column: string) => void;
  onColumnOrderChange: (columns: string[]) => void; onOpen: (row: Row) => void; loading: boolean;
  pinnedColumns?: readonly string[];
  columnOverrides?: Record<string, { emoji?: string; color?: string }>;
}) {
  const styleColumn = headers.find(header => ["style", "stylenumber", "sku"].includes(key(header)));
  const ordered = styleColumn ? [styleColumn, ...headers.filter(header => header !== styleColumn)] : headers;
  return <CustomDataTable storageKey={storageKey} headers={ordered} columnOrder={ordered}
    onColumnOrderChange={onColumnOrderChange} rows={rows} visibleColumns={visibleColumns}
    columnOverrides={columnOverrides || {}}
    sortCol={sortCol} sortDir={sortDir} onSort={onSort} loading={loading} showSelection={false}
    stickyColumnCount={styleColumn ? 1 : 0} pinnedColumns={pinnedColumns} headerPills suppressCellTooltips onRowClick={onOpen}
    renderCell={(value, header, row) => {
      if (header === styleColumn) return <button type="button" onClick={event => { event.stopPropagation(); onOpen(row); }} className="inline-flex items-center gap-1 font-bold text-indigo-700 hover:underline dark:text-indigo-300">{value || "Unknown"}<ExternalLink size={11} /></button>;
      if (["netchange", "diff", "difference"].includes(key(header))) {
        const quantity = Number(value);
        return <span className="tabular-nums">{value.trim() && Number.isFinite(quantity) ? `${quantity > 0 ? "+" : ""}${quantity.toLocaleString()}` : "Unknown"}</span>;
      }
      if (["reason", "whatchanged", "requestedby", "operation", "storelocation", "batchid", "result"].includes(key(header))) return <span className="block max-w-md whitespace-pre-wrap text-center">{value || "Unknown"}</span>;
      return undefined;
    }} />;
}
