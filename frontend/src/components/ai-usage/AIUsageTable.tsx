import { Children, isValidElement, createContext, useContext, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useStyleHubColumns } from "../stylehub/StyleHubColumnManager";
import { loadUserPreference } from "../../lib/columnPrefs";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { FiltersColumnsDropdown, PinnedColumnsDropdown, PinnedTableRow, useTableColumnPins } from "../custom-pages/Filters";
import ColorableTable from "../table/ColorableTable";
import { PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";

export type UsageSort = { column: string; direction: "asc" | "desc" };
function text(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return isValidElement<{children?: ReactNode}>(node) ? text(node.props.children) : "";
}
function cellValue(row: ReactNode, index: number): string {
  if (!isValidElement<{children?: ReactNode}>(row)) return "";
  const cell=Children.toArray(row.props.children)[index];
  if (!isValidElement<{children?: ReactNode; "data-sort-value"?: string | number}>(cell)) return "";
  if (cell.props["data-sort-value"] !== undefined) return String(cell.props["data-sort-value"]);
  // Secondary descriptions (emails, units, account labels) must not change the primary sort value.
  const primary=Children.toArray(cell.props.children).filter(child=>!isValidElement(child)||child.type!=="small");
  return text(primary).trim();
}
const numeric=(value:string) => {
  const cleaned=value.replace(/[$€£₹,%\s,]/g,"");
  return /^-?\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
};
const missing=(v:string)=>!v||["—","Not reported","Not allocated"].includes(v);
function compare(a:string,b:string):number {
  if(missing(a)||missing(b))return missing(a)===missing(b)?0:missing(a)?1:-1;
  const an=numeric(a),bn=numeric(b);
  return an!==null&&bn!==null?an-bn:a.localeCompare(b,undefined,{numeric:true,sensitivity:"base"});
}
export const AIUsageTableToolbar = createContext<HTMLDivElement | null>(null);

type Props = {
  headers: string[];
  children: ReactNode;
  empty?: boolean;
  sort?: UsageSort;
  onSort?: (sort: UsageSort) => void;
  loading?: boolean;
  columnControls?: boolean;
};

export default function AIUsageTable(props: Props) {
  const id = `ai-usages:${props.headers.join("|")}`;
  return props.columnControls
    ? <ConfigurableUsageTable key={id} id={id} {...props} />
    : <UsageTable key={id} id={id} {...props} />;
}

type RowLayout = { columnKeys: string[]; visibleKeys: string[]; order: string[]; pinned: string[] };

function ConfigurableUsageTable(props: Props & { id: string }) {
  const { id, headers } = props;
  const toolbar = useContext(AIUsageTableToolbar);
  const columns = useStyleHubColumns(headers.map(label => ({ key: label, label })), `${id}:columns`);
  const pins = useTableColumnPins(`${id}:pins`, id, columns.visibleColumns, { initialPins: () =>
    loadUserPreference<Record<string, string[]>>("ai-usages.columnPins", {}) });
  const visibleKeys = pins.rowProps.columnKeys;
  const rowProps = { ...pins.rowProps, columnKeys: headers, visibleKeys };
  const controls = <div className="flex flex-wrap items-center gap-1.5">
    <PinnedColumnsDropdown {...pins.menuProps} />
    <FiltersColumnsDropdown config={{
      columns: columns.orderedColumns.map(column => column.label),
      visibleColumns: visibleKeys,
      lockedColumns: visibleKeys.length === 1 ? visibleKeys : [],
      onToggleColumn: columns.toggle,
      onShowAll: () => columns.orderedColumns.forEach(column => {
        if (!columns.isVisible(column.key)) columns.toggle(column.key);
      }),
      onReset: columns.reset,
      onReorder: columns.move,
    }} />
  </div>;
  return <>{toolbar && createPortal(controls, toolbar)}<UsageTable {...props} rowProps={rowProps} /></>;
}

function UsageTable({ id, headers, children, empty = false, sort, onSort, loading = false, rowProps = { columnKeys: headers, visibleKeys: headers, order: headers, pinned: [] } }: Props & { id: string; rowProps?: RowLayout }) {
  const [localSort,setLocalSort]=useState<UsageSort|null>(null);
  const active=sort||localSort;
  const rows=Children.toArray(children);
  const index=active?headers.indexOf(active.column):-1;
  if(!onSort&&active&&index>=0) rows.sort((a,b)=>{const av=cellValue(a,index),bv=cellValue(b,index);return compare(av,bv)*(missing(av)||missing(bv)||active.direction==="asc"?1:-1)});
  return <ColorableTable key={id} id={id} className="ai-table-wrap"><table className="ai-table" aria-busy={loading}><thead><PinnedTableRow {...rowProps}>{headers.map(h=>{
    const selected=active?.column===h;
    const Icon=selected?(active.direction==="asc"?ArrowUp:ArrowDown):ArrowUpDown;
    return <th key={h} className="sticky top-0 bg-dark-bg2 z-10 py-2.5 px-2 text-center font-semibold border-b-2 border-dark-border" aria-sort={selected?(active.direction==="asc"?"ascending":"descending"):"none"}><button type="button" className={`${PRODUCT_TABLE_HEADER_PILL} hover:bg-indigo-500/20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${selected ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-800 dark:text-indigo-200" : ""}`} title={`Sort by ${h}`} aria-label={`Sort by ${h}`} disabled={loading} onClick={()=>{
      const next:UsageSort={column:h,direction:selected&&active.direction==="asc"?"desc":"asc"};
      if(onSort)onSort(next);else setLocalSort(next);
    }}><span>{h}</span><Icon size={10} aria-hidden/></button></th>;
  })}</PinnedTableRow></thead><tbody>{empty?<tr><td colSpan={rowProps.visibleKeys.length}><div className="ai-empty">No records match this view.</div></td></tr>:rows.map(row => isValidElement<ComponentPropsWithoutRef<"tr">>(row) && row.type === "tr"
    ? <PinnedTableRow key={row.key} {...row.props} {...rowProps} />
    : row)}</tbody></table></ColorableTable>;
}
