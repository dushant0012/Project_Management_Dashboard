import { createPortal } from "react-dom";
import {
  FilterToolbar, PinnedColumnsDropdown, PinnedTableRow, type ColumnOverrides,
  AdjustableColumnsProvider, AdjustableCol, changeColumnOrder, defaultColumnWidth,
  useTableControlsTarget, PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL, ProductTablePagination
} from "../custom-pages/Filters";
import { PanelColumnControls as PC } from "../panelColumns/PanelColumnControls";


import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import ColorableTable from "../table/ColorableTable";
import { useContext } from "react";
import { MarketingFiltersContext, marketingReportPath } from "../marketingFilters";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, CalendarDays, GitCompareArrows, RefreshCw } from "lucide-react";
import { request } from "../../lib/api";
import { ChoiceMenu } from "../task_management/ui";


// Soft header/title pill tones (rendered via the approved tm-gchip tint), cycled per column.
export const PILL_TONES = ["#7b68ee", "#0d9488", "#d97706", "#db2777", "#0284c7", "#16a34a"];

// Metric palette: the approved Option E violet for clicks, then teal / amber / rose —
// distinct in both themes and deliberately not the stock "Google blue".
export const METRICS = {
  clicks:      { label: "Total clicks",      color: "#7b68ee", fmt: (v: number) => fmtInt(v) },
  impressions: { label: "Total impressions", color: "#0d9488", fmt: (v: number) => fmtInt(v) },
  ctr:         { label: "Average CTR",       color: "#d97706", fmt: (v: number) => `${(v * 100).toFixed(1)}%` },
  position:    { label: "Average position",  color: "#db2777", fmt: (v: number) => v.toFixed(1) },
} as const;
export type MetricKey = keyof typeof METRICS;

export interface Row { clicks: number; impressions: number; ctr: number; position: number; [dim: string]: string | number }
export interface Totals { clicks: number; impressions: number; ctr: number; position: number }

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en-US");
export const fmtInt = (v: number) => whole.format(v);
export const fmtCompact = (v: number) => compact.format(v);
// Dates ("2026-10-27") or hours ("2026-10-28T23:00:00-07:00", 24-hour view).
export const fmtDay = (iso: string) => iso.includes("T")
  ? new Date(iso).toLocaleTimeString("en-US", { hour: "numeric" })
  : new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", { month: "numeric", day: "numeric", year: "2-digit" });

// Stale-while-revalidate, persisted in localStorage: a revisit or reload paints the last
// data instantly, then swaps in the server's copy (itself served from the backend snapshot store).
const STORE = "seo-console:v2:"; // bumped: v1 held multi-MB performance payloads
const memory = new Map<string, unknown>();
try { Object.keys(localStorage).filter(k => k.startsWith("seo-console:v1:")).forEach(k => localStorage.removeItem(k)); } catch { /* storage off */ }

function readStored<T>(path: string): T | undefined {
  if (memory.has(path)) return memory.get(path) as T;
  try {
    const raw = localStorage.getItem(STORE + path);
    if (raw) { const v = JSON.parse(raw) as T; memory.set(path, v); return v; }
  } catch { /* storage disabled or corrupt — fall through to the network */ }
  return undefined;
}

const PERSIST_MAX = 300_000; // chars; bigger payloads stay in memory only (keeps localStorage writes cheap)

function writeStored(path: string, value: unknown) {
  memory.set(path, value);
  try {
    const raw = JSON.stringify(value);
    if (raw.length <= PERSIST_MAX) localStorage.setItem(STORE + path, raw);
  } catch {
    // quota full: drop this dashboard's persisted entries and keep only the in-memory copy
    Object.keys(localStorage).filter(k => k.startsWith(STORE)).forEach(k => localStorage.removeItem(k));
  }
}

export function useConsoleData<T>(inputPath: string | null) {
  const marketing = useContext(MarketingFiltersContext);
  const path = marketingReportPath(inputPath, marketing);
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>(() => {
    const cached = path ? readStored<T>(path) : undefined;
    return { data: cached ?? null, error: "", loading: !!path && cached === undefined };
  });
  useEffect(() => {
    if (!path) return;
    const cached = readStored<T>(path);
    setState({ data: cached ?? null, error: "", loading: cached === undefined });
    let live = true;
    request<T>(path)
      .then(data => { writeStored(path, data); if (live) setState({ data, error: "", loading: false }); })
      .catch((e: Error) => {
        // keep showing cached data if we have it; surface the error only when there is nothing to show
        if (live) setState(s => ({ data: s.data, error: s.data ? "" : e.message || "Request failed", loading: false }));
      });
    return () => { live = false; };
  }, [path, marketing?.refreshKey]);
  return state;
}

export function SyncedAt({ at }: { at?: string | null }) {
  if (!at) return null;
  return <span className="text-xs text-dark-text3">Last update: {new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>;
}

// ── Console-style status tiles (click to toggle a series) + bar trend ───────

export interface Tile { key: string; label: string; value: number; color: string; note?: string }

export function StatusTiles({ tiles, active, onToggle }: {
  tiles: Tile[]; active?: Record<string, boolean>; onToggle?: (key: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-px overflow-hidden rounded-md">
      {tiles.map(t => {
        const on = active?.[t.key] ?? true;
        return (
          <button key={t.key} type="button" onClick={() => onToggle?.(t.key)}
            className="min-w-[160px] flex-1 cursor-pointer px-4 py-3 text-left transition-colors duration-150 sm:flex-none"
            style={on ? { background: t.color, color: "#fff" } : { background: "rgb(var(--bg3))" }}>
            <div className={`flex items-center gap-1.5 text-xs ${on ? "" : "text-dark-text2"}`}>
              <span className={`h-3 w-3 rounded-sm border ${on ? "border-white bg-white/90" : "border-dark-text3"}`} />{t.label}
            </div>
            <div className={`mt-1 text-[26px] font-semibold tabular-nums tracking-tight ${on ? "" : "text-dark-text"}`}>{fmtCompactBig(t.value)}</div>
            <div className={`h-4 text-[11px] ${on ? "text-white/85" : "text-dark-text3"}`}>{t.note ?? ""}</div>
          </button>
        );
      })}
    </div>
  );
}

const fmtCompactBig = (v: number) => (v >= 10000 ? fmtCompact(v) : fmtInt(v));

export function useHistory(site: string, prefix: string) {
  return useConsoleData<{ rows: Record<string, number | string>[] }>(
    `/seo-console/history?site=${encodeURIComponent(site)}&prefix=${encodeURIComponent(prefix)}`,
  );
}

/** Card / section title (tone kept for callers; titles are plain, as on Products). */
export function TitlePill({ children }: { children: React.ReactNode; tone?: string }) {
  return <span className="text-sm font-semibold text-dark-text">{children}</span>;
}

export function Card({ title, action, children, className = "", tone }: {
  title?: string; action?: React.ReactNode; children: React.ReactNode; className?: string; tone?: string;
}) {
  return (
    <section className={`rounded-md border border-dark-border bg-dark-bg2 ${className}`}>
      {(title || action) && (
        <header className="flex items-center justify-between px-6 pt-5 pb-2">
          {title && <h2><TitlePill tone={tone}>{title}</TitlePill></h2>}
          {action}
        </header>
      )}
      <div className="px-6 pb-5">{children}</div>
    </section>
  );
}

export function LinkButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="text-sm font-medium text-dark-accent hover:underline">
      {children} ›
    </button>
  );
}

export function Loading({ h = 260 }: { h?: number }) {
  return <div className="animate-pulse rounded-lg bg-dark-bg3/60" style={{ height: h }} />;
}

// ── Table: Products-panel look (pill headers, sticky header, numbered pagination) ──

export interface Column<T> {
  key: string;
  label: string;
  width?: number;
  sortable?: boolean;
  render: (row: T) => React.ReactNode;
}

export function seoColumnWidths(columns: { key: string; label: string; width?: number }[]) {
  if (columns.length <= 4) {
    const width = Math.max(200, ...columns.map(column => defaultColumnWidth({ ...column, width: undefined })));
    return Object.fromEntries(columns.map(column => [column.key, width]));
  }
  return Object.fromEntries(columns.map(column => [column.key, defaultColumnWidth({ ...column, width: column.width || (/url|page|issue|reason/i.test(column.key) ? 320 : 160) })]));
}

export function DataTable<T>({
  columns, rows, rowKey, sort, onSort, onRowClick, empty = "No rows", maxHeight = 640, tableId, title, updatedAt,
}: {
  columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string;
  sort?: { key: string; desc: boolean }; onSort?: (key: string) => void; onRowClick?: (row: T) => void;
  empty?: string; maxHeight?: number; tableId?: string; title?: string; updatedAt?: string | null;
}) {
  const id = tableId || columns.map(column => column.key).join("-");
  const controls = useTableControlsTarget(id, title || columns[0]?.label || "Table");
  return <ManagedSeoTable key={controls.scope} {...{ columns, rows, rowKey, sort, onSort, onRowClick, empty, maxHeight, controls, updatedAt }} />;
}

function ManagedSeoTable<T>({ columns, rows, rowKey, sort, onSort, onRowClick, empty, maxHeight, controls, updatedAt }: {
  columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string;
  sort?: { key: string; desc: boolean }; onSort?: (key: string) => void; onRowClick?: (row: T) => void;
  empty: string; maxHeight: number; controls: ReturnType<typeof useTableControlsTarget>; updatedAt?: string | null;
}) {
  const [hidden, setHidden] = useUserPreferenceState<string[]>(`${controls.scope}.hiddenColumns`, []);
  const [order, setOrder] = useUserPreferenceState<string[]>(`${controls.scope}.columnOrder`, []);
  const [pins, setPins] = useUserPreferenceState<string[]>(`${controls.scope}.pinnedColumns`, []);
  const [appearance, setAppearance] = useUserPreferenceState<ColumnOverrides>(`${controls.scope}.appearance`, {});
  const keys = columns.map(column => column.key);
  const visible = keys.filter(key => !hidden.includes(key));
  const ordered = [...new Set([...order, ...keys])].filter(key => visible.includes(key));
  const tableOrder = [...pins.filter(key => visible.includes(key)).slice(0, 2), ...ordered.filter(key => !pins.includes(key))];
  const widths = seoColumnWidths(columns);
  const tableId = `seo-table:${controls.scope}`;
  const toolbarControls = {
    updatedAt,
    csvExport: { tableIds: [tableId], filename: `seo-${controls.scope.replace(/[^a-z0-9]+/gi, "-")}.csv` },
    pinned: <PinnedColumnsDropdown tabLabel="Table" tabs={[{ value: tableId, label: "Selected table" }]} selectedTab={tableId} onTabChange={() => {}} columns={columns.filter(column => visible.includes(column.key))} pinned={pins} onToggle={key => setPins(previous => previous.includes(key) ? previous.filter(item => item !== key) : previous.length < 2 ? [...previous, key] : previous)} onClear={() => setPins([])} />,
    columns: <PC.MasterToolbar native={{
      columns: [...new Set([...order, ...keys])].map(key => columns.find(column => column.key === key)).filter(Boolean).map(column => column!.label),
      visibleColumns: columns.filter(column => visible.includes(column.key)).map(column => column.label),
      lockedColumns: visible.length === 1 ? columns.filter(column => visible.includes(column.key)).map(column => column.label) : [],
      onToggleColumn: label => { const key = columns.find(column => column.label === label)?.key; if (!key || (visible.length <= 1 && !hidden.includes(key))) return; setHidden(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key]); },
      onShowAll: () => setHidden([]), onReset: () => { setHidden([]); setOrder(keys); },
      onReorder: (source, target) => { const from = columns.find(column => column.label === source)?.key; const to = columns.find(column => column.label === target)?.key; if (from && to) setOrder(changeColumnOrder([...order, ...keys], from, to)); },
      columnOverrides: Object.fromEntries(columns.map(column => [column.label, appearance[column.key] || {}])),
      onUpdateOverride: (label, patch) => { const key = columns.find(column => column.label === label)?.key; if (key) setAppearance(previous => ({ ...previous, [key]: { ...previous[key], ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) } })); },
    }} />,
  };
  const toolbar = controls.renderToolbar ? controls.renderToolbar(toolbarControls) : <FilterToolbar {...toolbarControls} />;
  return <PC.Provider panelKey={controls.scope} resizable columnStyles={appearance} onColumnStyleChange={(key, patch) => setAppearance(previous => ({ ...previous, [key]: { ...previous[key], ...patch } }))}>
    <AdjustableColumnsProvider scope={controls.scope} columns={columns.map(column => ({ ...column, width: widths[column.key] }))} order={order} onOrderChange={setOrder} locked={pins}>
      {controls.selected && (controls.target ? createPortal(toolbar, controls.target) : controls.standalone ? <div className="flex flex-wrap justify-end gap-2 border-b border-dark-border px-3 py-2">{toolbar}</div> : null)}
      <div className="min-w-0 overflow-auto" style={{ maxHeight }}>
        <ColorableTable id={tableId}><table data-fixed-columns className="w-full table-fixed border-separate border-spacing-0 text-xs" style={{ minWidth: tableOrder.reduce((total, key) => total + widths[key], 0) }}>
          <colgroup>{tableOrder.map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={widths[key]} />)}<PC.Cols /></colgroup>
          <thead className="sticky top-0 z-[60] bg-dark-bg2">
            <PinnedTableRow columnKeys={keys} visibleKeys={visible} order={order} pinned={pins} appearance={appearance}>
              {columns.map(column => {
                const active = sort?.key === column.key;
                const Icon = !active ? ArrowUpDown : sort!.desc ? ArrowDown : ArrowUp;
                return <th key={column.key} aria-sort={active ? (sort!.desc ? "descending" : "ascending") : "none"} className={PRODUCT_TABLE_HEADER_CELL}>
                  {column.sortable && onSort ? <button type="button" onClick={() => onSort(column.key)} className={`${PRODUCT_TABLE_HEADER_PILL} cursor-pointer transition-colors hover:bg-indigo-500/20`} title={`Sort by ${column.label.toLowerCase()}`}>{column.label}<Icon size={11} className={active ? "" : "opacity-50"} /></button> : <span className={PRODUCT_TABLE_HEADER_PILL}>{column.label}</span>}
                </th>;
              })}<PC.Headers />
            </PinnedTableRow>
          </thead>
          <tbody>{rows.map(row => <PinnedTableRow key={rowKey(row)} columnKeys={keys} visibleKeys={visible} order={order} pinned={pins} appearance={appearance} onClick={onRowClick ? () => onRowClick(row) : undefined} className={`h-[52px] transition-colors hover:bg-dark-bg3/50 ${onRowClick ? "cursor-pointer" : ""}`}>
            {columns.map(column => <td key={column.key} className="border-b border-dark-border/50 px-3 py-2.5 text-center align-middle tabular-nums"><div className="mx-auto flex min-w-0 max-w-full items-center justify-center overflow-hidden">{column.render(row)}</div></td>)}<PC.Cells rowId={rowKey(row)} />
          </PinnedTableRow>)}{!rows.length && <tr><td colSpan={visible.length} className="px-4 py-12 text-center text-dark-text3">{empty}</td><PC.Spacer /></tr>}</tbody>
        </table></ColorableTable>
      </div>
    </AdjustableColumnsProvider>
  </PC.Provider>;
}

export function Pagination({ page, size, total, onPage, onSize, noun = "rows" }: {
  page: number; size: number; total: number; onPage: (p: number) => void; onSize?: (s: number) => void; noun?: string;
}) {
  return (
    <ProductTablePagination page={page + 1} totalPages={Math.ceil(total / size)} pageSize={size} totalCount={total}
      onPageChange={p => onPage(p - 1)} noun={noun}
      pageSizeOptions={onSize ? [25, 50, 100, 250] : undefined} onPageSizeChange={onSize} />
  );
}

export function downloadCsv(name: string, header: string[], rows: (string | number)[][]) {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const blob = new Blob([[header, ...rows].map(r => r.map(esc).join(",")).join("\n")], { type: "text/csv" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  a.click();
  URL.revokeObjectURL(a.href);
}

export function ErrorNote({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-red-500/30 bg-red-500/5 px-4 py-3 text-sm text-red-600 dark:text-red-300">
      {message}
    </div>
  );
}

/** Task-Management-style dropdown: ghost pill trigger ("Label: Value") + the approved tm-menu list. */
export function Pick<T extends string>({ label, value, options, onPick, render }: {
  label: string; value: T; options: readonly T[]; onPick: (v: T) => void; render?: (v: T) => React.ReactNode;
}) {
  const show = render ?? ((v: T) => v);
  return (
    <span className="tm-btn ghost sm !gap-1 !pr-1.5">
      <span className="tm-muted">{label}:</span>
      <ChoiceMenu label={label} value={value} options={options} onPick={onPick} render={v => <span className="font-medium">{show(v)}</span>} />
    </span>
  );
}

const longDay = (iso: string) => iso.includes("T")
  ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric" })
  : new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** One tidy strip for "which period, compared with what, how fresh" — used by every report. */
export function ContextBar({ start, end, prevStart, prevEnd, label, syncedAt }: {
  start?: string; end?: string; prevStart?: string | null; prevEnd?: string | null; label?: string; syncedAt?: string | null;
}) {
  const item = "inline-flex items-center gap-1.5 whitespace-nowrap";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md border border-dark-border bg-dark-bg2 px-3.5 py-2 text-[12.5px] text-dark-text2">
      {(label || start) && (
        <span className={item}><CalendarDays size={14} className="text-dark-accent" />
          <b className="font-medium text-dark-text">{label ?? `${longDay(start!)} – ${longDay(end!)}`}</b></span>
      )}
      {prevStart !== undefined && (
        <span className={item}><GitCompareArrows size={14} className="text-dark-text3" />
          {prevStart && prevEnd ? <>vs <span className="text-dark-text">{longDay(prevStart)} – {longDay(prevEnd)}</span></>
            : <span className="text-dark-text3">No comparison — Google keeps 16 months of data</span>}
        </span>
      )}
      {syncedAt && (
        <span className="tdo-updated ml-auto">
          Updated {new Date(syncedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
        </span>
      )}
    </div>
  );
}
