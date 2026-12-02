import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useMasterShared, type MasterFilters } from "../../lib/masterShared";
import { hasChoices, type PanelCustomColumn } from "../panelColumns/usePanelColumns";
import { useProductLookup, type ProductShareFilter } from "../../lib/masterProductFields";

const NO_PRODUCT_FILTERS: ProductShareFilter[] = [];

/**
 * Filters and pills the Master editor added (Customize → Filters), for any table that shows the Master columns.
 * The page's own rows are filtered in the browser, by the value each row has in that Master column.
 */
export type MasterTableFilter = {
  active: boolean;
  /** False when a pick is set and this row's value is different. */
  matches: (rowId: string) => boolean;
  /** False when a product filter (Inventory, Approval, ...) is picked and this row's style does not match. Rows without a style always pass. */
  matchesStyle: (style: string | null | undefined) => boolean;
  /** The bar to show above the table, or null when this table has no Master filters. */
  bar: ReactNode;
};

export function useMasterTableFilters(columns: PanelCustomColumn[], values: Record<string, Record<string, string>>, productFilters: ProductShareFilter[] = NO_PRODUCT_FILTERS): MasterTableFilter {
  const shared = useMasterShared();
  const lookup = useProductLookup();
  const [productPicks, setProductPicks] = useState<Record<string, string>>({});
  const config = shared.values["master.filters"]?.value as MasterFilters | undefined;
  const [picks, setPicks] = useState<Record<string, string>>({});
  const pick = (ids: string[] = []) => ids.map(id => columns.find(column => column.id === id)).filter((column): column is PanelCustomColumn => Boolean(column && hasChoices(column.type)));
  const dropdowns = useMemo(() => pick(config?.products), [config, columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const pills = useMemo(() => pick(config?.pills), [config, columns]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    const shown = new Set([...dropdowns, ...pills].map(column => column.id));
    const activePicks = Object.entries(picks).filter(([id, value]) => value && shown.has(id));
    const set = (id: string, value: string) => setPicks(previous => ({ ...previous, [id]: value }));
    const activeProduct = productFilters.map(filter => [filter, productPicks[filter.key]] as const).filter(([, value]) => value);
    const bar = dropdowns.length || pills.length || productFilters.length ? <div data-master-filter-bar className="flex flex-wrap items-center gap-x-3 gap-y-2" aria-label="Master filters">
      {productFilters.map(filter => <select key={filter.key} aria-label={`Filter by ${filter.label}`} value={productPicks[filter.key] || ""} onChange={event => setProductPicks(previous => ({ ...previous, [filter.key]: event.target.value }))}
        className="input-field h-9 min-w-[140px] shrink-0 text-[11px]">
        <option value="">{filter.label}: All</option>
        {filter.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>)}
      {dropdowns.map(column => <select key={column.id} aria-label={`Filter by ${column.label}`} value={picks[column.id] || ""} onChange={event => set(column.id, event.target.value)}
        className="input-field h-9 min-w-[140px] shrink-0 text-[11px]">
        <option value="">All {column.label}</option>
        {column.options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>)}
      {pills.map(column => <div key={column.id} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={column.label}>
        <span className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">{column.label}</span>
        {column.options.length === 0 && <span className="text-[11px] text-dark-text3">No pills yet</span>}
        {column.options.map(option => {
          const on = picks[column.id] === option;
          return <button key={option} type="button" aria-pressed={on} onClick={() => set(column.id, on ? "" : option)}
            className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${on ? "border-indigo-600 bg-indigo-600 text-white" : "border-dark-border bg-dark-bg2 text-dark-text2 hover:border-indigo-400 hover:text-dark-text"}`}>{option}</button>;
        })}
      </div>)}
      {(activePicks.length > 0 || activeProduct.length > 0) && <button type="button" onClick={() => { setPicks({}); setProductPicks({}); }} className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-500 hover:underline"><X size={10} />Clear</button>}
    </div> : null;
    return {
      active: activePicks.length > 0 || activeProduct.length > 0,
      matchesStyle: (style: string | null | undefined) => {
        if (!activeProduct.length || !style) return true;
        const product = lookup(style);
        // Still loading: keep the row until its product data arrives.
        return product === undefined ? true : product !== null && activeProduct.every(([filter, value]) => filter.test(product, value));
      },
      matches: (rowId: string) => activePicks.every(([id, value]) => values[rowId]?.[id] === value),
      bar,
    };
  }, [dropdowns, pills, picks, values, productFilters, productPicks, lookup]);
}

/**
 * Where the bar goes: into the page's own filter row, next to its "Search…" box, so the Master filters
 * sit with the page's filters. A page without a search box gets the bar just above the table instead.
 */
function mountBarHost(start: Element): HTMLDivElement | null {
  const table = start.closest("table") || start;
  const limit = start.closest("main") || document.body;
  const element = document.createElement("div");
  element.setAttribute("data-master-filter-host", "");
  let search: HTMLInputElement | null = null;
  for (let scope: Element | null = table.parentElement; scope && !search; scope = scope === limit ? null : scope.parentElement) {
    const boxes = Array.from(scope.querySelectorAll<HTMLInputElement>("input[placeholder]")).filter(input => /^search/i.test(input.placeholder)
      && !input.closest("table, [role='dialog'], nav, aside, [data-master-filter-host]") && input.offsetParent !== null
      // Only a search box above the table belongs to this table's filters.
      && Boolean(input.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING));
    search = boxes[boxes.length - 1] || null;
  }
  if (search) {
    // Climb from the input to the item that sits in a horizontal row of controls.
    let item: HTMLElement = search;
    let row = item.parentElement;
    for (let depth = 0; row && row !== limit && depth < 4; depth += 1, item = row, row = row.parentElement) {
      const style = getComputedStyle(row);
      if ((style.display === "flex" || style.display === "inline-flex") && !style.flexDirection.startsWith("column")) {
        // "contents": the bar becomes one more control in that row.
        element.style.display = "contents";
        row.insertBefore(element, item.nextSibling);
        return element;
      }
    }
    const block = search.parentElement;
    if (block?.parentElement) {
      element.className = "mt-2";
      block.parentElement.insertBefore(element, block.nextSibling);
      return element;
    }
  }
  const target = table.closest(".tc-table") || table;
  if (!target.parentElement) return null;
  // Stays in view while the table scrolls sideways.
  element.className = "border-b border-dark-border bg-dark-bg2 px-3 py-2";
  element.style.cssText = "position:sticky;left:0;z-index:5;";
  target.parentElement.insertBefore(element, target);
  return element;
}

function useBarHost(anchor: { current: Element | null }, wanted: boolean) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!wanted || !anchor.current) return;
    const element = mountBarHost(anchor.current);
    if (!element) return;
    setHost(element);
    return () => { element.remove(); setHost(null); };
  }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  return host;
}

/** Inside a <tr> of header cells: places the bar for that row's table. Renders a hidden cell as its anchor. */
export function MasterFilterBarAnchor({ bar }: { bar: ReactNode }) {
  const anchor = useRef<HTMLTableCellElement>(null);
  const host = useBarHost(anchor, Boolean(bar));
  return <><th hidden aria-hidden="true" ref={anchor} />{host && bar ? createPortal(bar, host) : null}</>;
}

/** Just before a table: places the bar for the table that follows. */
export function MasterFilterBarMount({ bar }: { bar: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const host = useBarHost(anchor, Boolean(bar));
  return <><span hidden aria-hidden="true" ref={anchor} />{host && bar ? createPortal(bar, host) : null}</>;
}

/** Inside a data <tr>: hides the row when it does not match the picked Master filters. Renders a hidden cell as its anchor. */
export function MasterRowFilterMarker({ hide }: { hide: boolean }) {
  const anchor = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    const row = anchor.current?.parentElement;
    if (!row) return;
    row.style.display = hide ? "none" : "";
    return () => { row.style.display = ""; };
  }, [hide]);
  return <td hidden aria-hidden="true" ref={anchor} />;
}
