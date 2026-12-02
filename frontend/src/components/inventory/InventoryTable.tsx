import ColorableTable from "../table/ColorableTable";
import { InventorySelect } from "./InventorySelect";
import { ArrowUp, ArrowDown, ArrowUpDown, Download } from "lucide-react";
import { createPortal } from "react-dom";
import type { DashboardPageTools } from "../../features/dashboardCustomization";
import { Children, cloneElement, createContext, isValidElement, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode, type CSSProperties } from "react";
import { api } from "../../lib/api";
import { inventoryApi } from "../../lib/inventoryWorkspaceApi";
import { inputClass, toolbarButtonClass } from "./presentation";

export const inventoryColumns = {
  availability: ["Edit", "Image", "Style", "SKU", "Brand / Store", "Size / Color", "Check source", "Warehouse available", "On hand", "Committed", "Vendor reported", "Status / Updated"],
  issues: ["Edit", "Image", "Style", "SKU", "Issue", "Status", "Owner", "Next action", "Opened", "Last updated"],
  orders: ["Edit", "Order", "Store / Channel", "Unavailable items", "Stock / shipping evidence", "Progress", "Owner", "Next action", "Date"],
  receiving: ["Edit", "Image", "Style", "SKU", "Reference", "Type", "Source status", "Expected", "Received", "Inspected", "Ready", "Damaged", "Action"],
  vendors: ["Edit", "Vendor", "Last received", "Last verified update", "Failed files", "Awaiting review", "Open batches", "Health", "Frequency (days)"],
  report: ["Edit", "Style / SKU", "Size / color", "Review"],
};
export type InventoryView = keyof typeof inventoryColumns;
export type InventoryCustomColumn = { id: string; label: string; type: "text" | "number" | "date" | "url" | "dropdown"; options?: string[] };
export type InventoryTableConfig = { base?: InventoryView; tools?: DashboardPageTools; openDetails?: boolean; pinned?: string[]; filterColumns?: string[]; hidden?: string[]; deleted?: string[]; order?: string[]; widths?: Record<string, number>; custom?: InventoryCustomColumn[]; overrides?: Record<string, { emoji?: string; color?: string; label?: string }>; density?: "comfortable" | "compact"; wrap?: boolean };
export const InventoryTableContext = createContext<{ pageId: string; view: InventoryView; config: InventoryTableConfig; canEdit: boolean; revision: number; exportTarget?: HTMLElement | null; onLayoutChange?: (patch: Pick<InventoryTableConfig, "order" | "widths">) => Promise<void> } | null>(null);

const legacyColumnAliases: Partial<Record<InventoryView, Record<string, string[]>>> = {
  availability: { "Item / SKU": ["Image", "Style", "SKU"] },
  issues: { Item: ["Image", "Style", "SKU"] },
  receiving: { "Item / store": ["Image", "Style", "SKU"], "Reference / source": ["Reference", "Type"] },
};
export const expandColumnIds = (view: InventoryView, ids?: string[]) => (ids || []).flatMap(id => legacyColumnAliases[view]?.[id] || id);
const nativeColumns = (view: InventoryView) => inventoryColumns[view].filter(column => column !== "Edit");
const defaultPinned: Record<InventoryView, string[]> = {
  availability: ["Edit", "Image", "Style"], issues: ["Edit", "Image", "Style"], orders: ["Edit", "Order"],
  receiving: ["Edit", "Image", "Style"], vendors: ["Edit", "Vendor"], report: ["Edit"],
};
const defaultWidths: Record<string, number> = {
  Edit: 68, Image: 72, Style: 150, SKU: 150, "Brand / Store": 170, "Size / Color": 130, "Check source": 160,
  "Warehouse available": 168, "On hand": 105, Committed: 115, "Vendor reported": 145, "Status / Updated": 170,
  Issue: 220, Status: 145, Owner: 155, "Next action": 210, Opened: 130, "Last updated": 140, Order: 130,
  "Store / Channel": 165, "Unavailable items": 220, "Stock / shipping evidence": 260, Progress: 155, Date: 130,
  Reference: 180, Type: 110, "Source status": 160, Expected: 105, Received: 105, Inspected: 105, Ready: 95,
  Damaged: 105, Action: 170, Vendor: 185, "Last received": 145, "Last verified update": 165, "Failed files": 120,
  "Awaiting review": 135, "Open batches": 120, Health: 130, "Frequency (days)": 145, "Style / SKU": 230,
  "Size / color": 180, Review: 240,
};

export function orderedColumns(view: InventoryView, config: InventoryTableConfig) {
  const all = [...inventoryColumns[view].map(label => ({ id: label, label })), ...(config.custom || [])].map(column => ({ ...column, label: config.overrides?.[column.id]?.label || column.label }));
  const savedOrder = expandColumnIds(view, config.order);
  const ids = [...new Set([...(savedOrder.includes("Edit") ? [] : ["Edit"]), ...savedOrder, ...all.map(c => c.id)])];
  const deleted = expandColumnIds(view, config.deleted);
  return ids.filter(id => !deleted.includes(id)).flatMap(id => all.find(column => column.id === id) || []);
}

function CustomCell({ column, initial, disabled, save }: { column: InventoryCustomColumn; initial: string; disabled: boolean; save: (value: string) => Promise<void> }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setValue(initial); }, [initial]);
  const commit = async (next = value) => {
    if (disabled || busy || next === initial) return;
    if (column.type === "url" && next && !/^https?:\/\//i.test(next)) { setError("Use an http or https URL"); return; }
    setBusy(true); setError("");
    try { await save(next); } catch (err) { setError(err instanceof Error ? err.message : "Could not save"); }
    finally { setBusy(false); }
  };
  if (disabled && !error) return <span>{initial || "—"}</span>;
  return <div className="mx-auto min-w-32 max-w-60">
    {column.type === "dropdown" ? <InventorySelect aria-label={column.label} value={value} onChange={e => { setValue(e.target.value); void commit(e.target.value); }} disabled={busy} className={`${inputClass} w-full text-center`}><option value="">Choose…</option>{column.options?.map(option => <option key={option}>{option}</option>)}</InventorySelect>
      : <input aria-label={column.label} type={column.type} maxLength={2000} value={value} disabled={busy} className={`${inputClass} w-full text-center`} onChange={e => setValue(e.target.value)} onBlur={() => void commit()} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />}
    {busy && <span className="text-[10px]">Saving…</span>}{error && <p role="alert" className="text-xs text-red-600">{error}</p>}
  </div>;
}

type Element = ReactElement<{ children?: ReactNode; "data-record-id"?: string; "data-inventory-column"?: string; className?: string; style?: CSSProperties }>;
const elements = (children: ReactNode) => Children.toArray(children).filter(isValidElement) as Element[];

const cellText = (node: ReactNode): string => {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(cellText).join(" ");
  if (isValidElement(node)) { const p = node.props as {children?: ReactNode; value?: string | number}; return p.value != null ? String(p.value) : cellText(p.children); }
  return "";
};

/** Preserve each native table's cells/actions while applying the shared view configuration. */
export function InventoryTable({ view, className, children, serverSort }: { view: InventoryView; className?: string; children: ReactNode; serverSort?: { columns: string[]; value?: { id: string; desc: boolean }; onChange: (value: { id: string; desc: boolean } | undefined) => void } }) {
  const context = useContext(InventoryTableContext);
  const active = context?.view === view ? context : null;
  const config = active?.config || {};
  const sections = elements(children);
  const body = sections.find(section => section.type === "tbody");
  const rows = elements(body?.props.children);
  const rowIds = rows.map(row => String(row.props["data-record-id"] || "")).filter(Boolean);
  const rowKey = JSON.stringify(rowIds);
  const customKey = JSON.stringify(config.custom || []);
  const [values, setValues] = useState<Record<string, Record<string, string>>>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<Record<string,string>>({});
  const [localSort,setSort]=useState<{id:string;desc:boolean}>();
  const sort = localSort || serverSort?.value;
  const changeSort = (id: string) => {
    const next = { id, desc: sort?.id === id ? !sort.desc : false };
    if (serverSort?.columns.includes(id)) { setSort(undefined); serverSort.onChange(next); }
    else { setSort(next); if (serverSort?.value) serverSort.onChange(undefined); }
  };
  const tableRef=useRef<HTMLTableElement>(null);
  const [offsets,setOffsets]=useState<Record<string,number>>({});
  const [layoutOrder, setLayoutOrder] = useState(config.order);
  const [widths, setWidths] = useState<Record<string,number>>(config.widths || {});
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [layoutError, setLayoutError] = useState("");
  const [dragged, setDragged] = useState<string>();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const resize = useRef<{id:string; x:number; width:number; final:number; before:Record<string,number>; measured:Record<string,number>} | null>(null);
  useEffect(() => { setLayoutOrder(config.order); setWidths(config.widths || {}); }, [config.order, config.widths, view]);
  useEffect(() => setSelected(new Set()), [view, rowKey]);
  const deletedColumns = expandColumnIds(view, config.deleted);
  const hiddenColumns = [...expandColumnIds(view, config.hidden), ...deletedColumns];
  const columns = orderedColumns(view, {...config, order:layoutOrder}).filter(c => !hiddenColumns.includes(c.id));
  const pinnedColumns = config.pinned ? expandColumnIds(view, config.pinned) : defaultPinned[view];
  const columnWidths = Object.fromEntries(columns.map(column => [column.id, widths[column.id] || defaultWidths[column.id] || 180]));
  const columnKey=JSON.stringify(columns.map(c=>c.id)), pinnedKey=JSON.stringify(pinnedColumns);
  useEffect(()=>{setFilters({});setSort(undefined);},[view]);
  useEffect(()=>{
    const table=tableRef.current; if(!table) return;
    const measure = () => {
      let left = 0;
      const result: Record<string, number> = {};
      Array.from(table.querySelectorAll('thead th')).forEach((cell, index) => {
        const id = columns[index]?.id;
        if (pinnedColumns.includes(id)) {
          result[id] = left;
          left += cell.getBoundingClientRect().width;
        }
      });
      // Row wrapping can resize the table without changing pinned column positions.
      setOffsets(previous => Object.keys(previous).length === Object.keys(result).length
        && Object.keys(result).every(id => previous[id] === result[id]) ? previous : result);
    };
    const observer=new ResizeObserver(measure);observer.observe(table);table.querySelectorAll("thead th").forEach(cell=>observer.observe(cell));measure();return()=>observer.disconnect();
  },[columnKey,pinnedKey,config.tools?.table]);
  useEffect(() => {
    const abort = new AbortController(); setReady(false); setError(""); setValues({});
    if (!active || !config.custom?.length || !rowIds.length) return;
    const load = async () => {
      const ids: string[] = JSON.parse(rowKey);
      const result: Record<string, Record<string, string>> = {};
      for (let offset = 0; offset < ids.length; offset += 100) {
        const response = await inventoryApi.tableContent(active.pageId, view, ids.slice(offset, offset + 100), abort.signal);
        Object.assign(result, response.items);
      }
      if (!abort.signal.aborted) { setValues(result); setReady(true); }
    };
    void load().catch(err => { if (!abort.signal.aborted) setError(err.message); });
    return () => abort.abort();
  }, [active?.pageId, active?.revision, view, rowKey, customKey]);
  if (!active) return <ColorableTable id="InventoryTable-1"><table className={className}>{sections.map(section => section.type === "thead"
    ? cloneElement(section, {}, elements(section.props.children).map(row => cloneElement(row, {}, elements(row.props.children).map(cell =>
        cloneElement(cell, {}, <span className="inventory-column-label">{cell.props.children}</span>)
      ))))
    : section)}</table></ColorableTable>;
  if(config.tools?.table===false) return null;
  const valueFor=(row:Element,id:string)=>{
    if (id === "Edit") return "";
    const index=nativeColumns(view).indexOf(id);
    return index>=0 ? cellText(elements(row.props.children)[index]?.props.children).trim() : String(values[String(row.props["data-record-id"])]?.[id] || "");
  };
  const filterColumns=expandColumnIds(view, config.filterColumns).filter(id => !deletedColumns.includes(id));
  let displayed=rows.filter(row=>config.tools?.filter===false || Object.entries(filters).every(([id,text])=>!filterColumns.includes(id) || valueFor(row,id).toLowerCase().includes(text.toLowerCase())));
  if(localSort && config.tools?.sorting!==false) displayed=[...displayed].sort((a,b)=>valueFor(a,localSort.id).localeCompare(valueFor(b,localSort.id),undefined,{numeric:true,sensitivity:"base"})*(localSort.desc?-1:1));
  const exportRows=()=>{
    const exportColumns=columns.filter(column=>column.id!=="Edit");
    const source=selected.size ? displayed.filter(row=>selected.has(String(row.props["data-record-id"] || ""))) : displayed;
    const quote=(value:string)=>'"'+(/^[=+@\t\r-]/.test(value)?"'"+value:value).replace(/"/g,'""')+'"';
    const text=[exportColumns.map(c=>c.label),...source.map(row=>exportColumns.map(c=>valueFor(row,c.id)))].map(row=>row.map(quote).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob(['\uFEFF'+text],{type:'text/csv;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download=`inventory-${view}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const exportButton = config.tools?.show_export !== false ? <button type="button" className={toolbarButtonClass} data-inventory-tooltip="Export current page as CSV" onClick={exportRows}><Download size={13} aria-hidden="true" />Export CSV</button> : null;
  const hasColumnFilters = config.tools?.filter !== false && Boolean(filterColumns.length);
  const canLayout = active.canEdit && Boolean(active.onLayoutChange) && !layoutBusy;
  const saveLayout = async (patch: Pick<InventoryTableConfig,"order" | "widths">) => {
    setLayoutBusy(true); setLayoutError("");
    try { await active.onLayoutChange?.(patch); }
    catch (reason) { setLayoutOrder(config.order); setWidths(config.widths || {}); setLayoutError(reason instanceof Error ? reason.message : "Could not save column layout"); }
    finally { setLayoutBusy(false); }
  };
  const moveColumn = (from:string,to:string) => {
    if (!canLayout || from===to) return;
    const next=orderedColumns(view,{...config,order:layoutOrder}).map(c=>c.id);
    const a=next.indexOf(from), b=next.indexOf(to); if(a<0 || b<0) return;
    next.splice(b,0,next.splice(a,1)[0]); setLayoutOrder(next); void saveLayout({order:next});
  };
  const renderRow = (row: Element, header: boolean) => {
    const cells = elements(row.props.children);
    const rowId = String(row.props["data-record-id"] || "");
    return cloneElement(row, {}, columns.map(column => {
      const index = nativeColumns(view).indexOf(column.id);
      const pinned= pinnedColumns.includes(column.id);
      const style:CSSProperties=pinned ? {position:"sticky",left:offsets[column.id] || 0,zIndex:header?5:2,background:"rgb(var(--bg2))"} : {};
      if (header) Object.assign(style, { position: "sticky", top: 0, zIndex: pinned ? 5 : 3 });
      const override = config.overrides?.[column.id];
      if (!header && override?.color) style.background = `${override.color}25`;
      style.width=columnWidths[column.id];
      style.minWidth=columnWidths[column.id];
      style.maxWidth=columnWidths[column.id];
      if (column.id === "Edit") {
        if (header) return <th key={column.id} data-inventory-column={column.id} style={style}><span className="inventory-column-label">Edit</span></th>;
        return <td key={column.id} data-inventory-column={column.id} style={style}><input type="checkbox" className="inventory-row-checkbox" aria-label={`Select ${rowId || "inventory row"}`} checked={selected.has(rowId)} disabled={!rowId} onChange={event => setSelected(previous => { const next=new Set(previous); if(event.target.checked) next.add(rowId); else next.delete(rowId); return next; })} /></td>;
      }
      if(header) return <th key={column.id} data-inventory-column={column.id} className="group relative" draggable={canLayout} onDragStart={event=>{if(resize.current){event.preventDefault();return;}setDragged(column.id);event.dataTransfer.setData("application/x-inventory-column",column.id);event.dataTransfer.effectAllowed="move";}} onDragEnd={()=>setDragged(undefined)} onDragOver={event=>{if(canLayout && dragged) event.preventDefault();}} onDrop={event=>{event.preventDefault();moveColumn(event.dataTransfer.getData("application/x-inventory-column"),column.id);setDragged(undefined);}} data-inventory-tooltip={canLayout ? "Drag header to reorder" : undefined} style={style} aria-sort={sort?.id===column.id ? sort.desc?"descending":"ascending" : "none"}>{config.tools?.sorting!==false ? <button type="button" data-inventory-tooltip={serverSort?.columns.includes(column.id) ? "Sort all matching inventory" : "Sort current page"} className={`inventory-column-label ${sort?.id===column.id ? "inventory-column-label--sorted" : ""}`} style={override?.color ? { background: `${override.color}25`, borderColor: `${override.color}70` } : undefined} onClick={()=>changeSort(column.id)}>{override?.emoji && <span>{override.emoji}</span>}<span title={column.label}>{column.label}</span><span className="inventory-column-sort" aria-hidden="true">{sort?.id===column.id ? sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} /> : <ArrowUpDown size={12} />}</span></button> : <span className="inventory-column-label" style={override?.color ? { background: `${override.color}25`, borderColor: `${override.color}70` } : undefined}>{override?.emoji && <span>{override.emoji}</span>}{column.label}</span>}{canLayout && <button type="button" draggable={false} aria-label={`Resize ${column.label}`} data-inventory-tooltip="Drag to resize; arrow keys adjust width" className="absolute -right-1 top-0 z-10 h-full w-3 touch-none cursor-col-resize opacity-0 hover:opacity-100 focus:opacity-100 group-hover:opacity-100" onClick={e=>e.stopPropagation()}
        onPointerDown={event=>{event.preventDefault();event.stopPropagation();const measured:Record<string,number>={...widths};tableRef.current?.querySelectorAll("thead th").forEach((cell,i)=>{measured[columns[i].id]=Math.round(cell.getBoundingClientRect().width);});const width=measured[column.id] || 180;resize.current={id:column.id,x:event.clientX,width,final:width,before:widths,measured};setWidths(measured);event.currentTarget.setPointerCapture(event.pointerId);}}
        onPointerMove={event=>{const r=resize.current;if(!r)return;r.final=Math.round(Math.max(60,Math.min(600,r.width+event.clientX-r.x)));setWidths({...r.measured,[r.id]:r.final});}}
        onPointerUp={event=>{const r=resize.current;if(!r)return;resize.current=null;event.currentTarget.releasePointerCapture(event.pointerId);void saveLayout({widths:{...r.measured,[r.id]:r.final}});}}
        onPointerCancel={()=>{if(resize.current)setWidths(resize.current.before);resize.current=null;}}
        onKeyDown={event=>{if(!["ArrowLeft","ArrowRight"].includes(event.key))return;event.preventDefault();event.stopPropagation();const width=widths[column.id] || event.currentTarget.parentElement!.getBoundingClientRect().width;const next={...widths,[column.id]:Math.max(60,Math.min(600,Math.round(width)+(event.key==="ArrowRight"?10:-10)))};setWidths(next);void saveLayout({widths:next});}}><span className="mx-auto block h-full w-px bg-indigo-400/70" /></button>}</th>;
      if (index >= 0) return cells[index] ? cloneElement(cells[index], { key: column.id, "data-inventory-column": column.id, style:{...cells[index].props.style,...style} }) : null;
      const definition = config.custom!.find(c => c.id === column.id)!;
      return <td key={column.id} style={style}><CustomCell key={`${rowId}:${column.id}`} column={definition} initial={String(values[rowId]?.[column.id] ?? "")} disabled={!active.canEdit || !ready} save={async value => {
        await api.customPages.saveRowContent(active.pageId, { source_key: `inventory-table:${view}`, row_id: rowId, content_id: column.id, content_kind: definition.type, value: { value } });
        setValues(previous => ({ ...previous, [rowId]: { ...previous[rowId], [column.id]: value } }));
      }} /></td>;
    }));
  };
  return <>{layoutError && <p role="alert" className="p-3 text-xs text-red-600">Column layout could not save: {layoutError}</p>}{error && <p role="alert" className="p-3 text-xs text-red-600">Custom columns could not load: {error}. Refresh to retry.</p>}
    {active.exportTarget && exportButton && createPortal(exportButton, active.exportTarget)}
    {(hasColumnFilters || (!active.exportTarget && exportButton)) && <div className="flex flex-wrap items-center justify-between gap-2 p-3">
      <div className="flex flex-wrap gap-2">{config.tools?.filter!==false && filterColumns.map(id=>{const c=orderedColumns(view,config).find(c=>c.id===id);return c ? <label key={id} className="text-[10px] text-dark-text3">{c.label}<input aria-label={`Filter ${c.label} on current page`} className={`${inputClass} mt-1 block w-40`} value={filters[id] || ""} onChange={e=>setFilters(current=>({...current,[id]:e.target.value}))}/></label>:null;})}</div>
      {!active.exportTarget && exportButton}
    </div>}
    {selected.size > 0 && <div className="inventory-selection-bar" role="status"><strong>{selected.size} selected</strong><span>Export CSV will include selected rows only.</span><button type="button" onClick={()=>setSelected(new Set())}>Clear</button></div>}
    <ColorableTable id="InventoryTable-2"><table ref={tableRef} style={{tableLayout:"fixed",width:columns.reduce((sum,c)=>sum+columnWidths[c.id],0),minWidth:"100%"}} className={`${className || ""} ${config.density === "compact" ? "[&_td]:!py-2 [&_th]:!py-2" : ""} ${config.wrap === false ? "[&_td]:whitespace-nowrap" : "[&_td]:break-words [&_td]:overflow-hidden"}`}>
      {sections.map(section => section.type === "thead" || section.type === "tbody" ? cloneElement(section, {}, (section.type === "tbody" ? displayed : elements(section.props.children)).map(row => renderRow(row, section.type === "thead"))) : section)}
    </table></ColorableTable>{!displayed.length && rows.length>0 && <p className="p-5 text-center text-xs text-dark-text3">No records on this page match these column filters.</p>}</>;
}
