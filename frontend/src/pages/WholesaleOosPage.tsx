import { FilterToolbar, DASHBOARD_DATE_WINDOWS } from "../components/custom-pages/Filters";
import { dashboardPeriodRange, dashboardPeriodStart, type DashboardPeriod } from "../lib/dateRange";
import { matchesTableDateRange, type TableDateRange } from "../lib/tableDateRange";
import ProductSelect from "../components/products/ProductSelect";
import {
  RefreshButton, datePresetActions, type FiltersColumnsConfig,
  TableControlsWorkspace, PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL, ProductTablePagination,
  ProductTableSortButton
} from "../components/custom-pages/Filters";
import { PanelColumnControls as PC, type PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { Children, cloneElement, isValidElement, type ReactElement } from "react";
import { ProductTableView as ColorableTable, ProductDataRow } from "../components/table/ProductTableView";

import { SkTable } from "../components/ui/SkeletonPrimitives";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import PageSkeleton from "../components/ui/PageSkeleton";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  RefreshCw, Search, AlertTriangle, Inbox,
  ChevronUp, ChevronDown, ChevronsUpDown, Check, X,
} from "lucide-react";
import { api } from "../lib/api";
import WholesaleOosDrawer, { type OosOrder } from "../components/WholesaleOosDrawer";
import { WHOLESALE_OOS_COLUMNS } from "./wholesaleOosColumns";


/* ── Wholesale OOS ─────────────────────────────────────────────
 * One row per wholesale order that came in short, not one row per shortage.
 * The sheet behind this keeps a block of rows per order — the first carries the
 * order number and the decision, the rest carry the other out-of-stock lines —
 * and reading it as a flat table is exactly what made the old tab unusable.
 *
 * The queue answers one question per order and answers it without a sideways
 * scroll: how old, whose store, which order, how short, where it stands, what
 * the customer asked for, who is holding it. Everything else the sheet records
 * lives in the drawer, one press away, where there is room to read it.
 *
 * The sheet owns the height it is given — `min-h-0 flex-1` all the way down to
 * the scroller — so there is no measured pixel height and no second scrollbar.
 */

type Item = {
  sku: string;
  qty_ordered: number;
  qty_available: number;
  colors: string[];
  sizes: string[];
  approved_sku: string;
  approved_qty: string;
  sheet_row: number;
};

type Payload = {
  orders: OosOrder[];
  totals: {
    orders: number; open: number; needs_decision: number; waiting: number;
    decided: number; done: number; items: number; replacements: number;
  };
  facets: { channels: string[]; dates: string[] };
  sheet_url: string;
  fetched_at: string;
  stale?: boolean;
};

type Props = {
  embedded?: boolean;
  onLastUpdatedChange?: (d: Date) => void;
  refreshSignal?: number;
  canEdit?: boolean;
  visibleColumns?: Record<string, boolean>;
};

// ── one chip, used everywhere ─────────────────────────────────
type Tone = "risk" | "warn" | "ok" | "slate";

const PILL: Record<Tone, string> = {
  risk:  "border-red-200 bg-red-50 text-red-700 ring-red-500/10 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-400 dark:ring-red-400/10",
  warn:  "border-amber-200 bg-amber-50 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-400 dark:ring-amber-400/10",
  ok:    "border-emerald-200 bg-emerald-50 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10",
  slate: "border-slate-200 bg-slate-50 text-slate-600 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
};

const TONE_BAR: Record<Tone, string> = {
  risk: "bg-red-500", warn: "bg-amber-500", ok: "bg-emerald-500",
  slate: "bg-slate-400 dark:bg-slate-500",
};

function Pill({ tone = "slate", className = "", children }: {
  tone?: Tone; className?: string; children: React.ReactNode;
}) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 truncate rounded-md border px-2 py-1 text-[11px] font-semibold leading-none ring-1 ring-inset shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ${PILL[tone]} ${className}`}>
      {children}
    </span>
  );
}

/* The sheet's own vocabulary, coloured. "Ship As Is" is the quiet one, a
   replacement is the one that costs work, a cancellation is the one to notice. */
const DECISION_TONE: Record<string, Tone> = {
  replace: "warn", as_is: "slate", cancel: "risk", refund: "risk", other: "slate",
};

/* Derived from the sheet's Final/What CX Want the same way the queue does. */
const STATUS_TONE: Record<string, Tone> = {
  open: "risk", waiting: "warn", decided: "slate", cancel: "warn", done: "ok", other: "slate",
};

/** The Colour and Size cells the sheet fills in per SKU, folded into one line
 *  for the mobile card. The drawer shows them per item, as badges. */
function replacementOptions(order: OosOrder): string {
  const colors = new Set<string>();
  const sizes = new Set<string>();
  for (const item of order.items) {
    item.colors.forEach((c) => colors.add(c));
    item.sizes.forEach((z) => sizes.add(z));
  }
  const parts: string[] = [];
  if (colors.size) parts.push([...colors].join(", "));
  if (sizes.size) parts.push([...sizes].join(", "));
  return parts.join(" · ");
}

/* ── column headings ───────────────────────────────────────────
 * Each heading carries the tone of the thing underneath it, so the eye can find
 * a column by colour before it reads the word. Sorting on a column overrides
 * that with the active indigo, which is the one piece of state the header has.
 */
const HEAD_PILL =
  "relative inline-flex items-center justify-center whitespace-nowrap rounded-md border px-2.5 py-1 " +
  "text-[10px] font-semibold uppercase tracking-wide ring-1 ring-inset shadow-sm backdrop-blur-md " +
  "transition-colors duration-150";

type HeadTone = "date" | "store" | "order" | "items" | "status" | "decision" | "owner" | "active";

const HEAD_TONE: Record<HeadTone, string> = {
  date:     "border-sky-200 bg-sky-50/80 text-sky-700 ring-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
  store:    "border-violet-200 bg-violet-50/80 text-violet-700 ring-violet-500/10 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/10",
  order:    "border-slate-300 bg-slate-100/80 text-slate-700 ring-slate-500/10 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  items:    "border-rose-200 bg-rose-50/80 text-rose-700 ring-rose-500/10 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/10",
  status:   "border-amber-200 bg-amber-50/80 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/10",
  decision: "border-teal-200 bg-teal-50/80 text-teal-700 ring-teal-500/10 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/10",
  owner:    "border-emerald-200 bg-emerald-50/80 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/10",
  active:   "border-indigo-300 bg-indigo-50/90 text-indigo-700 ring-indigo-500/20 dark:border-indigo-400/50 dark:bg-indigo-500/20 dark:text-indigo-300 dark:ring-indigo-400/20",
};

/** The status dot inside a pill, matched to the pill's own tone. */
const TONE_DOT: Record<Tone, string> = {
  risk: "bg-red-500", warn: "bg-amber-500", ok: "bg-emerald-500",
  slate: "bg-slate-400 dark:bg-slate-500",
};

type SortKey = "date" | "order" | "channel" | "items" | "status" | "decision" | "assignee";
type SortState = { by: SortKey; dir: "asc" | "desc" };

export { WHOLESALE_OOS_COLUMNS };

function HeadCell({
  label, sortKey, sort, onSort, width = "", tone, style,
}: {
  label: string; sortKey?: SortKey; sort?: SortState;
  onSort?: (key: SortKey) => void; width?: string; tone: Exclude<HeadTone, "active">; style?: React.CSSProperties;
}) {
  const active = sortKey && sort?.by === sortKey;
  const skin = active ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200" : "";

  return (
    <th
      scope="col" style={style}
      aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`${PRODUCT_TABLE_HEADER_CELL} ${width}`}
    >
      <span className="flex items-center justify-center">
        {sortKey && onSort ? (
          <ProductTableSortButton direction={active ? sort!.dir : undefined} onSort={() => onSort(sortKey)}>{label}</ProductTableSortButton>
        ) : (
          <span className={`${PRODUCT_TABLE_HEADER_PILL} ${skin}`}>{label}</span>
        )}
      </span>
    </th>
  );
}

/** One body cell. Centred both ways, at the sheet's own density. */
function Cell({ className = "", children, ...props }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td {...props} className={`px-2 py-2 text-center align-middle text-xs text-slate-600 dark:text-dark-text2 ${className}`}>
      {children}
    </td>
  );
}

/** Two letters for an avatar. */
function initials(name: string): string {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/* ── assigning from the queue ──────────────────────────────────
 * The same control the Chargeback queue uses: a menu in a portal at fixed
 * coordinates, because inside the sheet's own scroller it would be clipped.
 */
function AssigneeCell({ row, people, canEdit, onChange }: {
  row: OosOrder;
  people: { id?: number; name: string; email?: string }[];
  canEdit: boolean;
  onChange: (sheetRow: number, assignment: any) => void;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  /* Two different facts, shown in one column but never conflated. The sheet's
     Person cell is who the workbook says is on it; an assignment is who this
     dashboard handed it to. The assignment wins when both exist, and a name that
     came from the sheet says so on hover rather than passing as ours. */
  const assigned = row.assignment?.assignee || "";
  const fromSheet = row.person || "";
  const current = assigned || fromSheet;
  const sheetOnly = !assigned && !!fromSheet;

  const place = useCallback(() => {
    const box = anchor.current?.getBoundingClientRect();
    if (!box) return;
    const width = 232;
    const left = Math.min(Math.max(8, box.left + box.width / 2 - width / 2), window.innerWidth - width - 8);
    const below = window.innerHeight - box.bottom;
    const top = below > 300 ? box.bottom + 6 : Math.max(8, box.top - 6 - Math.min(300, people.length * 34 + 76));
    setAt({ top, left });
  }, [people.length]);

  useEffect(() => {
    if (!open) return;
    place();
    const follow = () => {
      const box = anchor.current?.getBoundingClientRect();
      if (!box || box.bottom < 0 || box.top > window.innerHeight) { setOpen(false); return; }
      place();
    };
    window.addEventListener("resize", follow);
    window.addEventListener("scroll", follow, true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); anchor.current?.focus(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
      if (!items.length) return;
      const here = items.indexOf(document.activeElement as HTMLElement);
      const step = e.key === "ArrowDown" ? 1 : -1;
      items[(here + step + items.length) % items.length]?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", follow);
      window.removeEventListener("scroll", follow, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, place]);

  async function pick(name: string) {
    setBusy(true); setFailed(false);
    try {
      if (name) {
        const r: any = await api.setWholesaleOosAssignment(row.sheet_row, name);
        onChange(row.sheet_row, r.assignment);
      } else {
        await api.clearWholesaleOosAssignment(row.sheet_row);
        onChange(row.sheet_row, null);
      }
      setOpen(false);
    } catch {
      setFailed(true);
    } finally { setBusy(false); }
  }

  if (!canEdit) {
    return current ? (
      <span
        className="inline-flex items-center gap-1.5"
        title={sheetOnly ? `${current} — from the sheet's Person column` : `Handled by ${current}`}
      >
        <span
          aria-hidden
          className={`flex h-6 w-6 items-center justify-center rounded-md text-[10px] font-semibold ${
            assigned
              ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"
              : "bg-slate-100 text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2"
          }`}
        >
          {initials(current)}
        </span>
        <span className={`truncate text-[12px] font-semibold ${
          assigned ? "text-emerald-700 dark:text-emerald-400" : "text-slate-600 dark:text-dark-text2"
        }`}>{current}</span>
      </span>
    ) : (
      <span className="text-[12px] text-slate-400 dark:text-dark-text3">Unassigned</span>
    );
  }

  return (
    <>
      <button disabled={Boolean(busy)} aria-busy={Boolean(busy)}
        ref={anchor}
        type="button"
        onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={
          sheetOnly
            ? `${current} — from the sheet's Person column. Press to assign it here.`
            : current
              ? `Handled by ${current}. Press to change.`
              : "Press to assign somebody"
        }
        className={`group/assign mx-auto inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[12px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
          assigned
            ? "font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/10"
            : sheetOnly
              ? "text-slate-600 hover:bg-slate-100 dark:text-dark-text2 dark:hover:bg-dark-bg3"
              : "text-slate-400 hover:bg-slate-100 hover:text-emerald-700 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-emerald-400"
        }`}
      >
        {current ? (
          <span
            aria-hidden
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold ${
              assigned
                ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"
                : "bg-slate-100 text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2"
            }`}
          >
            {initials(current)}
          </span>
        ) : null}
        <span className="truncate">{current || "Assign"}</span>
        <ChevronDown
          size={11} aria-hidden
          className="shrink-0 opacity-0 transition-opacity group-hover/assign:opacity-50 group-focus-visible/assign:opacity-50"
        />
      <span className="sr-only">{(busy) ? "Saving…" : ""}</span></button>

      {open && at && createPortal(
        <>
          <div className="fixed inset-0 z-[95]" onClick={() => setOpen(false)} />
          <div
            ref={menu}
            role="listbox"
            aria-label="Choose who handles this order"
            style={{ top: at.top, left: at.left, width: 232 }}
            onClick={e => e.stopPropagation()}
            className="tdo-menu-in fixed z-[96] flex max-h-[300px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_20px_44px_-14px_rgba(15,23,42,0.35)] dark:border-dark-border2 dark:bg-dark-bg2 dark:shadow-[0_20px_44px_-14px_rgba(0,0,0,0.75)]"
          >
            <div className="shrink-0 border-b border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-500 dark:border-dark-border dark:text-dark-text3">
              {current ? "Change who handles this" : "Assign this order"}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {failed && <p className="px-2 py-1.5 text-[11px] text-red-600 dark:text-red-400">That did not save. Try again.</p>}
              {!people.length && <p className="px-2 py-1.5 text-[11px] text-slate-500 dark:text-dark-text3">Nobody to choose from yet.</p>}

              {people.map(person => {
                const on = person.name === current;
                return (
                  <button
                    key={person.email || person.name}
                    type="button" role="option" aria-selected={on} disabled={busy}
                    onClick={() => pick(person.name)}
                    className={`flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                      on ? "bg-emerald-50 dark:bg-emerald-500/15" : "hover:bg-slate-100 dark:hover:bg-dark-bg3"
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold ${
                        on
                          ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/25 dark:text-emerald-200"
                          : "bg-slate-100 text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2"
                      }`}
                    >
                      {initials(person.name)}
                    </span>
                    {/* The name and nothing else. An email under every row made
                        the list twice as tall and answered a question nobody
                        working this queue was asking. */}
                    <span className={`min-w-0 flex-1 truncate text-[12px] ${
                      on ? "font-semibold text-emerald-700 dark:text-emerald-300" : "text-slate-700 dark:text-dark-text2"
                    }`}>
                      {person.name}
                    </span>
                    {on && <Check size={13} aria-hidden className="shrink-0 text-emerald-600 dark:text-emerald-400" />}
                  </button>
                );
              })}
            </div>

            {current && (
              <button
                type="button" disabled={busy} onClick={() => pick("")}
                className="shrink-0 cursor-pointer border-t border-slate-200 px-3 py-2 text-left text-[12px] text-rose-600 transition-colors hover:bg-rose-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:border-dark-border dark:text-rose-400 dark:hover:bg-rose-500/10"
              >
                Leave it unassigned
              </button>
            )}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}

function shortDate(value: string): string {
  if (!value) return "—";
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The headline number on a row: how many SKUs on this order came in short. */
function ShortBadge({ count }: { count: number }) {
  return (
    <span
      className={`inline-flex h-7 min-w-[30px] items-center justify-center rounded-md border px-2 text-[12px] font-bold tabular-nums ring-1 ring-inset ${
        count > 0
          ? "border-rose-200 bg-rose-50 text-rose-700 ring-rose-500/10 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/10"
          : "border-slate-200 bg-slate-50 text-slate-500 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3 dark:ring-white/5"
      }`}
    >
      {count}
    </span>
  );
}

type WholesaleOosPeriod = DashboardPeriod;
function matchesWholesaleOosPeriod(value: string, period: WholesaleOosPeriod, now = new Date()): boolean {
  if (period === "all") return true;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return false;
  if (period === "today" || period === "yesterday") {
    const start = new Date(now); start.setHours(0, 0, 0, 0); if (period === "yesterday") start.setDate(start.getDate() - 1);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    return date >= start && date < end;
  }
  const cutoff = dashboardPeriodStart(period, now);
  return date >= cutoff && date <= now;
}
function WholesaleDataRow({ children, order, styles, ...props }: any) {
  const cells = Children.toArray(children).map((node, index) => ({ node, index, key: isValidElement<any>(node) ? (node.props as any)["data-col"] : undefined }));
  const rank = (key?: string) => key && order.includes(key) ? order.indexOf(key) : 10000;
  cells.sort((left, right) => rank(left.key) - rank(right.key) || left.index - right.index);
  return <ProductDataRow {...props}>{cells.map(({ node, key }) => { const color = key && styles[`wholesale:${key}`]?.color; return color && isValidElement(node) ? cloneElement(node as ReactElement<any>, { style: { ...(node.props as any).style, backgroundColor: `${color}25` } }) : node; })}</ProductDataRow>;
}

export default function WholesaleOosPage({
  embedded = false, onLastUpdatedChange, refreshSignal = 0, canEdit = true, visibleColumns = {},
}: Props) {
  const [dateRange, setDateRange] = useUserPreferenceState<TableDateRange>("wholesaleOos.dateRange", { start: "", end: "" });
  const [period, setPeriod] = useUserPreferenceState<WholesaleOosPeriod>("wholesaleOos.period", "all");
  const [columnVisibility, setColumnVisibility] = useUserPreferenceState<Record<string, boolean>>("wholesaleOos.columnVisibility", {});
  const [savedColumnOrder, setColumnOrder] = useUserPreferenceState<string[]>("wholesaleOos.columnOrder", WHOLESALE_OOS_COLUMNS.map(column => column.key));
  const [columnStyles, setColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("wholesaleOos.columnStyles", {});
  const columnOrder = [...new Set([...savedColumnOrder, ...WHOLESALE_OOS_COLUMNS.map(column => column.key)])];
  const isColumnVisible = (key: string) => visibleColumns[key] !== false && columnVisibility[key] !== false;
  const tableColumns = WHOLESALE_OOS_COLUMNS.filter(column => isColumnVisible(column.key)).sort((left, right) => columnOrder.indexOf(left.key) - columnOrder.indexOf(right.key));
  const columnUser = useMemo(() => { try { return JSON.parse(localStorage.getItem("tdo_user") || "null"); } catch { return null; } }, []);
  const updateColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  const [modalTab, setModalTab] = useState("overview");
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(true);
  const [channel, setChannel] = useState("");
  const [openOrder, setOpenOrder] = useState<OosOrder | null>(null);
  const [people, setPeople] = useState<{ id?: number; name: string; email?: string }[]>([]);
  const [sort, setSort] = useState<SortState>({ by: "date", dir: "desc" });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const toggleSort = useCallback((by: SortKey) => {
    setSort(s => (s.by === by ? { by, dir: s.dir === "asc" ? "desc" : "asc" } : { by, dir: "asc" }));
  }, []);

  const load = useCallback(async (refresh = false) => {
    refresh ? setRefreshing(true) : setLoading(true);
    setError(null);
    try {
      const payload = await api.getWholesaleOos(refresh) as Payload;
      setData(payload);
      onLastUpdatedChange?.(payload.fetched_at ? new Date(payload.fetched_at) : new Date());
    } catch (e: any) {
      setError(e?.message || "Could not read the Wholesale OOS sheet.");
    } finally {
      setLoading(false); setRefreshing(false);
    }
  }, [onLastUpdatedChange]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (refreshSignal > 0) load(true);
  }, [refreshSignal]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!canEdit) return;
    api.getWholesaleOosAssignees()
      .then((r: any) => setPeople(r.assignees || []))
      .catch(() => setPeople([]));
  }, [canEdit]);

  const orders = data?.orders ?? [];

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const kept = orders.filter(o => {
      if (channel && o.channel !== channel) return false;
      if (dateRange.start || dateRange.end ? !matchesTableDateRange(o.date, dateRange) : !matchesWholesaleOosPeriod(o.date, period)) return false;
      if (!needle) return true;
      return (
        o.order_number.toLowerCase().includes(needle) ||
        o.channel.toLowerCase().includes(needle) ||
        (o.assignment?.assignee || o.person || "").toLowerCase().includes(needle) ||
        o.items.some(i => i.sku.toLowerCase().includes(needle))
      );
    });

    const dir = sort.dir === "asc" ? 1 : -1;
    const value = (o: OosOrder): string | number => {
      switch (sort.by) {
        case "order": return o.order_number;
        case "channel": return o.channel;
        case "items": return o.items_count;
        case "status": return o.status;
        case "decision": return o.decision;
        case "assignee": return o.assignment?.assignee || o.person || "";
        default: return o.date;
      }
    };
    return [...kept].sort((a, b) => {
      const x = value(a), y = value(b);
      if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
      return String(x).localeCompare(String(y)) * dir;
    });
  }, [orders, query, channel, sort, period, dateRange]);

  useEffect(() => { setPage(1); }, [query, channel, sort, orders.length, pageSize, period, dateRange]);

  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const paged = useMemo(
    () => visible.slice((page - 1) * pageSize, page * pageSize),
    [visible, page, pageSize],
  );

  const openOrderIndex = openOrder ? visible.findIndex(order => order.id === openOrder.id) : -1;
  const navigateOrder = (direction: -1 | 1) => { const index = openOrderIndex + direction; if (openOrderIndex < 0 || index < 0 || index >= visible.length) return; setPage(Math.floor(index / pageSize) + 1); setOpenOrder(visible[index]); };
  const columnLabel = (key: string) => columnStyles[`wholesale:${key}`]?.label || WHOLESALE_OOS_COLUMNS.find(column => column.key === key)?.label || key;
  const keyForLabel = (label: string) => WHOLESALE_OOS_COLUMNS.find(column => columnLabel(column.key) === label)?.key;
  const columnsConfig: FiltersColumnsConfig = {
    columns: columnOrder.filter(key => WHOLESALE_OOS_COLUMNS.some(column => column.key === key) && visibleColumns[key] !== false).map(columnLabel),
    visibleColumns: tableColumns.map(column => columnLabel(column.key)),
    onToggleColumn: label => { const key = keyForLabel(label); if (key) setColumnVisibility(previous => ({ ...previous, [key]: previous[key] === false })); },
    onShowAll: () => setColumnVisibility({}), onReset: () => { setColumnVisibility({}); setColumnOrder(WHOLESALE_OOS_COLUMNS.map(column => column.key)); },
    onReorder: (source, target) => { const from = keyForLabel(source), to = keyForLabel(target); if (!from || !to) return; const order = [...columnOrder]; const index = order.indexOf(to); order.splice(order.indexOf(from), 1); order.splice(index, 0, from); setColumnOrder(order); },
    columnOverrides: Object.fromEntries(WHOLESALE_OOS_COLUMNS.map(column => [columnLabel(column.key), columnStyles[`wholesale:${column.key}`] || {}])),
    onUpdateOverride: (label, patch) => { const key = keyForLabel(label); if (key) updateColumnStyle(`wholesale:${key}`, { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }); },
    onDeleteColumn: label => { const key = keyForLabel(label); if (key) setColumnVisibility(previous => ({ ...previous, [key]: false })); },
  };
  const applyAssignment = useCallback((sheetRow: number, assignment: any) => {
    setData(d => d && ({
      ...d,
      orders: d.orders.map(o => (o.sheet_row === sheetRow ? { ...o, assignment } : o)),
    }));
    setOpenOrder(o => (o && o.sheet_row === sheetRow ? { ...o, assignment } : o));
  }, []);

  const applyOrder = useCallback((updated: OosOrder) => {
    setData(d => d && ({
      ...d,
      orders: d.orders.map(o => (o.sheet_row === updated.sheet_row ? { ...o, ...updated } : o)),
    }));
    setOpenOrder(o => (o && o.sheet_row === updated.sheet_row ? { ...o, ...updated } : o));
  }, []);

  const totals = data?.totals;

  /* The toolbar sits inside the sheet's own frame, so the table reads as one
     object rather than a card floating under a strip of controls. */
  const tools = (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {totals && (
        <div className="order-last ml-auto flex flex-wrap items-center gap-1.5">
          <Pill tone="slate">
            <span className="tabular-nums">{visible.length}</span>
            {visible.length === orders.length ? " orders" : ` of ${orders.length}`}
          </Pill>
          {totals.open > 0 && (
            <Pill tone="risk">
              <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${TONE_DOT.risk}`} />
              <span className="tabular-nums">{totals.open}</span> open
            </Pill>
          )}
          {totals.waiting > 0 && (
            <Pill tone="warn">
              <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${TONE_DOT.warn}`} />
              <span className="tabular-nums">{totals.waiting}</span> waiting
            </Pill>
          )}
          {totals.done > 0 && (
            <Pill tone="ok">
              <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${TONE_DOT.ok}`} />
              <span className="tabular-nums">{totals.done}</span> done
            </Pill>
          )}
        </div>
      )}

      {searchOpen || query ? (
        <div className="relative order-first flex items-center">
          <label htmlFor="woos-search" className="sr-only">Search orders</label>
          <Search size={16} aria-hidden className="pointer-events-none absolute left-3 text-slate-400 dark:text-dark-text3" />
          <input
            id="woos-search" autoFocus type="search"
            className="input-field h-9 w-[min(320px,58vw)] !pl-9 !pr-8 text-xs"
            placeholder="Search orders, SKUs or people"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onBlur={() => setSearchOpen(true)}
          />
          {query && (
            <button
              type="button" aria-label="Clear the search"
              onClick={() => { setQuery(""); setSearchOpen(true); }}
              className="absolute right-2 cursor-pointer text-slate-400 transition-colors hover:text-slate-700 dark:text-dark-text3 dark:hover:text-dark-text"
            >
              <X size={13} aria-hidden />
            </button>
          )}
        </div>
      ) : (
        <button
          type="button" onClick={() => setSearchOpen(true)}
          title="Search orders" aria-label="Search orders"
          className="input-field flex h-9 w-9 cursor-pointer items-center justify-center p-0 text-dark-text3 focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <Search size={16} aria-hidden />
        </button>
      )}

      {!!data?.facets.channels.length && (
        <>
          <ProductSelect aria-label="Filter by store" value={channel} onChange={event => setChannel(event.target.value)} className="input-field h-9 min-w-[160px] text-xs">
            <option value="">All stores</option>{data.facets.channels.map(store => <option key={store} value={store}>{store}</option>)}
          </ProductSelect>
        </>
      )}

    </div>
  );

  const calendarRange = dateRange.start || dateRange.end ? dateRange : dashboardPeriodRange(period);
  return (
    <PC.Provider resizable panelKey="w_list.wholesale_oos" user={columnUser} columnStyles={columnStyles} onColumnStyleChange={updateColumnStyle}>
    <TableControlsWorkspace scope="WholesaleOosPage" renderToolbar={table => <FilterToolbar {...table}
      updatedAt={data?.fetched_at}
      columns={<PC.MasterToolbar native={columnsConfig} onRenameNative={canEdit ? (label, next) => { const key = keyForLabel(label); if (key) updateColumnStyle(`wholesale:${key}`, { label: next }); } : undefined} />}
      dateRange={{ startDate: calendarRange.start, endDate: calendarRange.end, presetsInCalendar: true, onChange: (start, end) => { setDateRange({ start, end }); setPeriod("all"); } }}
      period={{ value: !dateRange.start && !dateRange.end && /^\d+d$/.test(period) ? Number.parseInt(period, 10) : null, options: period === "14d" ? [7, 14, 30, 60, 90] : DASHBOARD_DATE_WINDOWS, onChange: days => { setDateRange({ start: "", end: "" }); setPeriod(`${days}d` as WholesaleOosPeriod); } }}
      presets={datePresetActions(["today", "yesterday", "24h", "mtd", "ytd", "all"] as const, dateRange.start || dateRange.end ? null : period, value => { setDateRange({ start: "", end: "" }); setPeriod(value); })}
      actions={<RefreshButton onRefresh={() => load(true)} refreshing={refreshing} disabled={loading} label="Sync Sheet" busyLabel="Syncing..." />}
      refresh={{ onRefresh: () => load(false), refreshing: loading && !!data, disabled: loading || refreshing }}
    />}>
    <div className={`wholesale-oos-page flex h-full min-h-0 min-w-0 w-full max-w-full flex-col gap-3 overflow-hidden ${embedded ? "" : "p-4 sm:p-5"}`}>
      {data?.stale && (
        <p className="flex shrink-0 items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          Showing the last copy that loaded — the sheet could not be reached just now.
        </p>
      )}

      {<PageLoadingBoundary className="!h-auto min-h-0 flex-1 overflow-hidden [&>.tdo-loading-content]:!h-auto [&>.tdo-loading-content]:gap-3 [&>.tdo-loading-content]:overflow-hidden" loading={Boolean(loading && !data)}  skeleton={<PageSkeleton name="Wholesale out of stock queue" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={10} rowHeight={40} columns={tableColumns.map(({ key, label }) => ({ key, label, kind: "text" as const }))} /></PageSkeleton>}>{(loading && !data) ? null : (error ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white text-center dark:border-dark-border dark:bg-dark-bg2">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-400">
            <AlertTriangle size={18} aria-hidden />
          </span>
          <p className="max-w-sm px-4 text-[12px] leading-relaxed text-slate-700 dark:text-dark-text2">{error}</p>
          <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" onClick={() => load(true)}>Try again</button>
        </div>
      ) : (
        <>
          {tools}
          {/* Desktop: one row per order, edge to edge, no sideways scroll. */}
          <div className="card hidden min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-0 md:flex">

            {!visible.length ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3">
                  <Inbox size={18} aria-hidden />
                </span>
                <p className="text-[13px] font-semibold text-slate-800 dark:text-dark-text2">
                  {orders.length ? "Nothing matches those filters" : "No orders on the sheet"}
                </p>
                <p className="max-w-sm px-4 text-[12px] leading-relaxed text-slate-500 dark:text-dark-text3">
                  {orders.length ? "Clear the search, or pick another store." : "Nothing has been logged as short yet."}
                </p>
              </div>
            ) : (
              <>
                {/* The sheet's own scroller is the ONLY one on this view — the
                    flex chain above hands it a definite height, so the page
                    behind it has nothing left to scroll. `overscroll-contain`
                    keeps a wheel that reaches the last row from chaining into
                    whatever is hosting the tab. */}
                <div data-sheet-scroll className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain">
                  <ColorableTable id="WholesaleOosPage-1" label="Wholesale OOS orders" order={columnOrder} onOrderChange={setColumnOrder} manageColumns={false}><table className={`w-full table-fixed border-separate border-spacing-0 text-xs`}>
                    <thead>
                      <tr>
                        {tableColumns.map(column => (
                          cloneElement(HeadCell({ style: columnStyles[`wholesale:${column.key}`]?.color ? { backgroundColor: `${columnStyles[`wholesale:${column.key}`].color}25` } : undefined, tone: column.tone, label: `${columnStyles[`wholesale:${column.key}`]?.emoji || ""} ${columnLabel(column.key)}`.trim(), sortKey: column.key, sort, onSort: toggleSort }), { key: column.key, "data-col": column.key })
                        ))}
                      <PC.Headers /></tr>
                    </thead>

                    <tbody className="divide-y divide-dark-border/50">
                      {paged.map(o => {
                        const statusTone = STATUS_TONE[o.status_key] ?? "slate";
                        return (
                          <WholesaleDataRow order={columnOrder} styles={columnStyles}
                            key={o.id}
                            tabIndex={0}
                            role="button"
                            aria-label={`Open order ${o.order_number}`}
                            onClick={() => setOpenOrder(o)}
                            onKeyDown={e => {
                              if (e.target !== e.currentTarget) return;
                              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpenOrder(o); }
                            }}
                            className="group h-[52px] cursor-pointer transition-colors duration-150 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 dark:hover:bg-dark-bg3/40"
                          >
                            {isColumnVisible("date") && <Cell data-col="date" className="whitespace-nowrap tabular-nums">{shortDate(o.date)}</Cell>}

                            {isColumnVisible("channel") && <Cell data-col="channel" className="whitespace-nowrap">
                              {o.channel
                                ? <span className="font-medium text-slate-700 dark:text-dark-text2">{o.channel}</span>
                                : <span className="text-slate-400 dark:text-dark-text3">—</span>}
                            </Cell>}

                            {isColumnVisible("order") && <Cell data-col="order" className="whitespace-nowrap font-mono text-[13px] font-bold tabular-nums text-slate-900 transition-colors group-hover:text-indigo-600 dark:text-dark-text dark:group-hover:text-indigo-300">
                              {o.order_number}
                            </Cell>}

                            {isColumnVisible("items") && <Cell data-col="items"><ShortBadge count={o.items_count} /></Cell>}

                            {isColumnVisible("status") && <Cell data-col="status" className="whitespace-nowrap">
                              <Pill tone={statusTone}>
                                <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${TONE_DOT[statusTone]}`} />
                                {o.status || "—"}
                              </Pill>
                            </Cell>}

                            {isColumnVisible("decision") && <Cell data-col="decision" className="whitespace-nowrap">
                              {o.decision
                                ? <Pill tone={DECISION_TONE[o.decision_key] ?? "slate"}>{o.decision}</Pill>
                                : <span className="text-[12px] text-slate-400 dark:text-dark-text3">Not decided</span>}
                            </Cell>}

                            {isColumnVisible("assignee") && <Cell data-col="assignee" className="whitespace-nowrap">
                              <AssigneeCell row={o} people={people} canEdit={canEdit} onChange={applyAssignment} />
                            </Cell>}
                          <PC.Cells rowId={o.id} /></WholesaleDataRow>
                        );
                      })}

                    </tbody>
                  </table></ColorableTable>
                </div>

                <ProductTablePagination
                  page={page}
                  totalPages={totalPages}
                  pageSize={pageSize}
                  totalCount={visible.length}
                  noun="orders"
                  pageSizeOptions={[50, 100, 250]}
                  onPageChange={setPage}
                  onPageSizeChange={setPageSize}
                  pageSizeControl={<ProductSelect aria-label="Rows per page" value={pageSize} onChange={event => setPageSize(Number(event.target.value))} className="input-field mr-1 h-8 min-w-[90px] text-[10px]">{[50, 100, 250].map(size => <option key={size} value={size}>{size}/page</option>)}</ProductSelect>}
                />
              </>
            )}
          </div>

          {/* Mobile: the same orders as cards. */}
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto md:hidden">
            {!visible.length ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-slate-200 bg-white py-14 text-center dark:border-dark-border dark:bg-dark-bg2">
                <Inbox size={18} aria-hidden className="text-slate-400 dark:text-dark-text3" />
                <p className="text-[12px] font-semibold text-slate-800 dark:text-dark-text2">
                  {orders.length ? "Nothing matches those filters" : "No orders on the sheet"}
                </p>
              </div>
            ) : paged.map(o => (
              <button
                key={o.id} type="button" onClick={() => setOpenOrder(o)}
                aria-label={`Open order ${o.order_number}`}
                className="relative w-full shrink-0 cursor-pointer overflow-hidden rounded-xl border border-slate-200 bg-white p-3.5 pl-4 text-left transition-colors duration-150 hover:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border dark:bg-dark-bg2 dark:hover:border-dark-border2"
              >
                <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${TONE_BAR[STATUS_TONE[o.status_key] ?? "slate"]}`} />
                <div className="flex flex-wrap items-center gap-1.5">
                  {o.decision
                    ? <Pill tone={DECISION_TONE[o.decision_key] ?? "slate"}>{o.decision}</Pill>
                    : <Pill tone="risk">No decision yet</Pill>}
                  <Pill tone="slate">{o.channel}</Pill>
                  {o.final && <Pill tone={/cancel/i.test(o.final) ? "warn" : "ok"}>{o.final}</Pill>}
                  <span className="ml-auto text-[11px] tabular-nums text-slate-500 dark:text-dark-text3">{shortDate(o.date)}</span>
                </div>
                <p className="mt-2.5 font-mono text-[14px] font-bold tabular-nums text-slate-900 dark:text-dark-text">{o.order_number}</p>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-dark-text3">
                  {o.items_count === 1 && o.items[0] ? o.items[0].sku : `${o.items_count} SKUs out of stock`}
                  {replacementOptions(o) ? ` · ${replacementOptions(o)}` : ""}
                </p>
              </button>
            ))}

            {!!visible.length && (
              <ProductTablePagination
                page={page}
                totalPages={totalPages}
                pageSize={pageSize}
                totalCount={visible.length}
                noun="orders"
                pageSizeOptions={[50, 100, 250]}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
                pageSizeControl={<ProductSelect aria-label="Rows per page" value={pageSize} onChange={event => setPageSize(Number(event.target.value))} className="input-field mr-1 h-8 min-w-[90px] text-[10px]">{[50, 100, 250].map(size => <option key={size} value={size}>{size}/page</option>)}</ProductSelect>}
              />
            )}
          </div>
        </>
      ))}</PageLoadingBoundary>}

      {openOrder && (
        <WholesaleOosDrawer
          key={openOrder.id} position={openOrderIndex + 1} total={visible.length} selectedTab={modalTab} onTabChange={setModalTab} onPrevious={openOrderIndex > 0 ? () => navigateOrder(-1) : undefined} onNext={openOrderIndex >= 0 && openOrderIndex < visible.length - 1 ? () => navigateOrder(1) : undefined}
          order={openOrder}
          canEdit={canEdit}
          people={people}
          onClose={() => setOpenOrder(null)}
          onAssignmentChange={applyAssignment}
          onOrderChange={applyOrder}
        />
      )}
    </div>
    </TableControlsWorkspace></PC.Provider>
  );
}

export type { Item };
