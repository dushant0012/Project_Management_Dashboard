import { cloneElement, createContext, isValidElement, useContext, useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { ColumnHeaderPill, ColumnMoveGrip, useColumnMoveSelection } from "./ColumnMoveGrip";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";

const MIME = "application/x-dashboard-column";
export const clampColumnWidth = (width: number) => Math.max(48, Math.min(1000, Math.round(width)));
export function changeColumnOrder(order: string[], source: string, target: string, swap = false) {
  const next = [...new Set(order)];
  const from = next.indexOf(source), to = next.indexOf(target);
  if (from < 0 || to < 0 || from === to) return next;
  if (swap) [next[from], next[to]] = [next[to], next[from]];
  else { next.splice(from, 1); next.splice(to, 0, source); }
  return next;
}
type Column = { key: string; label: string; width?: number };
/** Leave space for the palette, grip, sorting indicator, cell padding, and resize handle. */
export function defaultColumnWidth(column: Column) {
  return Math.max(column.width || 140, Math.ceil(Array.from(column.label).length * 8 + 100));
}

type ContextValue = {
  scope: string; columns: Column[]; locked: string[]; widths: Record<string, number>;
  fitHeader: (key: string, width: number) => void;
  selected: string | null; select: (key: string | null) => void;
  resize: (key: string, width: number, commit?: boolean) => void;
  reorder: (source: string, target: string, swap?: boolean) => void;
};
const Context = createContext<ContextValue | null>(null);

/** Shared native-column drag, swap, and resize behavior. Custom extension columns may keep their own manager. */
export function AdjustableColumnsProvider({ scope, columns, order, onOrderChange, locked = [], disabled = false, children }: {
  scope: string; columns: Column[]; order: string[]; onOrderChange: (order: string[]) => void;
  locked?: string[]; disabled?: boolean; children: ReactNode;
}) {
  const [saved, setSaved] = useUserPreferenceState<Record<string, number>>(`${scope}.columnWidths`, {}, !disabled);
  const [live, setLive] = useState<Record<string, number>>({});
  const [fitted, setFitted] = useState<Record<string, number>>({});
  const fitHeader = useCallback((key: string, width: number) => {
    setFitted(previous => (previous[key] || 0) >= width ? previous : { ...previous, [key]: width });
  }, []);

  const [selected, select] = useColumnMoveSelection();
  useEffect(() => { if (selected && (!columns.some(column => column.key === selected) || locked.includes(selected))) select(null); }, [selected, columns, locked, select]);
  const context: ContextValue = {
    scope, columns, locked, selected, select, fitHeader,
    // A saved width can grow a column. It cannot shrink the header below its label, or one pill clips while the rest of the row does not.
    widths: Object.fromEntries(columns.map(column => {
      const floor = Math.max(defaultColumnWidth(column), fitted[column.key] || 0);
      return [column.key, Math.max(floor, live[column.key] || saved[column.key] || 0)];
    })),
    resize: (key, value, commit = false) => {
      const width = clampColumnWidth(value);
      if (commit) { setSaved(previous => ({ ...previous, [key]: width })); setLive(previous => { const next = { ...previous }; delete next[key]; return next; }); }
      else setLive(previous => ({ ...previous, [key]: width }));
    },
    reorder: (source, target, swap = false) => {
      if (disabled || locked.includes(source) || locked.includes(target)) return;
      onOrderChange(changeColumnOrder([...order, ...columns.map(column => column.key)], source, target, swap));
      select(null);
    },
  };
  return <Context.Provider value={disabled ? null : context}>{children}</Context.Provider>;
}

export function AdjustableCol({ columnKey, defaultWidth }: { columnKey: string; defaultWidth: number }) {
  const context = useContext(Context);
  return <col style={{ width: context?.widths[columnKey] || defaultWidth }} />;
}

export function useAdjustableTableWidth(columns: { key: string; width: number }[]) {
  const context = useContext(Context);
  return columns.reduce((total, column) => total + (context?.widths[column.key] || column.width), 0);
}

function ColumnResizeHandle({ columnKey, label }: { columnKey: string; label: string }) {
  const context = useContext(Context)!;
  const resize = useRef<{ start: number; width: number; next: number } | null>(null);
  const handleRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const header = handleRef.current?.closest("th");
    const content = header?.querySelector<HTMLElement>("[data-column-header-content]");
    if (!header || !content) return;
    let frame = 0;
    let disposed = false;
    const measure = () => {
      const clone = content.cloneNode(true) as HTMLElement;
      Object.assign(clone.style, { position: "absolute", width: "max-content", minWidth: "max-content", maxWidth: "none", visibility: "hidden", pointerEvents: "none", font: getComputedStyle(content).font });
      document.body.appendChild(clone);
      const padding = getComputedStyle(header);
      const width = Math.ceil(clone.scrollWidth + parseFloat(padding.paddingLeft || "0") + parseFloat(padding.paddingRight || "0") + 10);
      clone.remove();
      context.fitHeader(columnKey, width);
    };
    const schedule = () => { if (disposed) return; cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    schedule();
    // ColorableTable adds its palette after mount; include that control in the measurement.
    const observer = new MutationObserver(schedule);
    observer.observe(content, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
    document.fonts?.ready.then(schedule);
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); };
  }, [columnKey, label, context.fitHeader]);

  const finish = () => { if (resize.current) { context.resize(columnKey, resize.current.next, true); resize.current = null; } };
  return <>
    <span ref={handleRef} role="separator" aria-orientation="vertical" aria-label={`Resize ${label} column`} tabIndex={0}
      title="Drag to resize; arrow keys adjust width" className="absolute right-0 top-0 z-[80] h-full w-2 cursor-col-resize touch-none border-r-2 border-transparent hover:border-indigo-400 focus:border-indigo-400 focus:outline-none"
      onClick={event => { event.preventDefault(); event.stopPropagation(); }}
      onPointerDown={event => { event.preventDefault(); event.stopPropagation(); const width = event.currentTarget.closest("th")?.getBoundingClientRect().width || 140; resize.current = { start: event.clientX, width, next: width }; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => { if (!resize.current) return; resize.current.next = clampColumnWidth(resize.current.width + event.clientX - resize.current.start); context.resize(columnKey, resize.current.next); }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={event => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); const width = event.currentTarget.closest("th")?.getBoundingClientRect().width || 140; context.resize(columnKey, width + (event.key === "ArrowRight" ? 10 : -10), true); } }} />
  </>;
}

/** Decorate React-owned cells without moving DOM nodes or changing sorting/cell actions. */
export function useAdjustableColumnCells() {
  const context = useContext(Context);
  return (node: ReactNode, key: string | undefined, header = false): ReactNode => {
    if (!context || !key || !isValidElement(node)) return node;
    const column = context.columns.find(item => item.key === key);
    if (!column) return node;
    const cell = node as ReactElement<any>;
    const width = context.widths[key] || column.width;
    const content = header ? cell.props.children ?? cell.props.label ?? column.label : cell.props.children;
    return cloneElement(cell, {
      "data-col": key,
      style: { ...cell.props.style, ...(width ? { width, minWidth: width, maxWidth: width } : {}), ...(header && !cell.props.className?.includes("sticky") ? { position: "relative" } : {}) },
      ...(header ? {
        onClickCapture: (event: any) => { if (context.selected && !context.locked.includes(key) && !event.target.closest('[role="separator"], [data-column-width-controls], [data-column-move-grip], [data-color-slot]')) { event.preventDefault(); event.stopPropagation(); if (context.selected !== key) context.reorder(context.selected, key, true); else context.select(null); } else cell.props.onClickCapture?.(event); },
        onDragOver: (event: any) => { if (!context.locked.includes(key) && event.dataTransfer.types.includes(MIME)) event.preventDefault(); cell.props.onDragOver?.(event); },
        onDrop: (event: any) => { const raw = event.dataTransfer.getData(MIME); if (!raw) return; event.preventDefault(); event.stopPropagation(); try { const source = JSON.parse(raw); if (source.scope === context.scope) context.reorder(source.key, key); } catch {} },
      } : {}),
    }, header ? <><div data-column-header-content className="flex min-w-0 items-center justify-center pr-1.5">
      <ColumnHeaderPill grip={!context.locked.includes(key) ? <ColumnMoveGrip columnKey={key} label={column.label} selected={context.selected} onSelect={context.select}
        onSwap={(source, target) => context.reorder(source, target, true)} onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData(MIME, JSON.stringify({ scope: context.scope, key })); }} /> : undefined}>
        {content}
      </ColumnHeaderPill>
    </div><ColumnResizeHandle columnKey={key} label={column.label} /></> : content);
  };
}
