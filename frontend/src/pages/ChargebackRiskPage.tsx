import { PanelTitle } from "../components/products/PanelTitle";
import { OrdersFilters } from "../components/orders/OrdersToolbar";
import ColorableTable from "../components/table/ColorableTable";
import { OrdersToolbar, OrdersToolbarContext } from "../components/orders/OrdersToolbar";
import { TableLoadingBoundary } from "../components/ui/TableLoadingBoundary";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { SkBlock, SkCardGrid } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ShieldAlert, RefreshCw, Search, AlertTriangle,
  Inbox, UserRound, CircleHelp, Layers,
  Flame, PhoneCall, ChevronUp, ChevronDown, ChevronsUpDown, Check,
} from "lucide-react";
import { api } from "../lib/api";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import ChargebackCaseDrawer, { type CaseRow } from "../components/ChargebackCaseDrawer";

/* ── Chargeback Risk ───────────────────────────────────────────
 * A work queue, not a report. Every row is one customer who sounds likely to
 * dispute a charge, and the only question the page has to answer is *which one
 * do I pick up next* — so it is built around that and nothing else.
 *
 * Three decisions follow from it:
 *
 *   1. **Sorted by urgency, always.** Critical first, then by date. There is no
 *      sort control, because a queue that can be sorted into a misleading order
 *      is worse than one that cannot be sorted at all.
 *   2. **The tiles are filters.** The four figures at the top are the questions
 *      people actually ask ("what's critical?", "what isn't matched to an
 *      order?"), so clicking one narrows the list instead of merely reporting a
 *      number. A figure you cannot act on is decoration.
 *   3. **The order number is the door.** Clicking it opens the case, which is
 *      where every action lives. The row itself stays a summary.
 *
 * The sheet is the source of truth; the queue never writes back to it. What the
 * dashboard adds — who is handling a case — is stored separately and merged on
 * read, so the two can never fight.
 */

interface Props {
  /** Set when rendered inside another page's tab (Customer Service). Drops the
   *  page padding and the <h1>, which the host already provides — nesting them
   *  gives a second scrollbar and a duplicate title. */
  embedded?: boolean;
  /** Reports when the sheet was last read, so the host can show it on its own
   *  Connection Sheet tab. Same contract as MissedCallsPage. */
  onLastUpdatedChange?: (d: Date | null) => void;
  /** Increment to force a re-read, so the host's Refresh button drives this
   *  view and the tab needs no second Refresh of its own. */
  refreshSignal?: number;
  /** Day range from the host page's date picker, as `YYYY-MM-DD`.
   *
   *  When the host supplies one it becomes the only day filter and this view
   *  hides its own audit-run picker. Two day filters on one screen — one at the
   *  top of Customer Service, one inside the tab — is how a reader ends up
   *  distrusting both. Standalone, with no host, the view keeps its own. */
  dateFrom?: string;
  dateTo?: string;
  useHostDateRange?: boolean;
  canEdit?: boolean;
  /** Per-person grant for the case details drawer (Customer Service → Chargeback Risk). */
  canOpenCase?: boolean;
}

type Payload = {
  cases: CaseRow[];
  totals: {
    cases: number; critical: number; high: number; medium: number; low: number;
    unresolved_orders: number; latest_run: string | null;
    latest_run_cases: number; runs: number;
  };
  facets: {
    dates: string[];
    priorities: [string, number][];
    next_steps: [string, number][];
  };
  sheet_url: string;
  fetched_at: string;
  stale?: boolean;
  error?: string;
};

type Focus = "all" | "critical" | "attention" | "unmatched";

/* ── the pill system ───────────────────────────────────────────
 * One rectangular chip, six tones, every tone written out for both themes.
 *
 * Rectangular on purpose: `rounded-md` reads as a label attached to data, where
 * a fully-rounded chip reads as a dismissible tag. The corner radius is the same
 * 6px everywhere on this page, so nothing looks like a different species of
 * control than its neighbour.
 *
 * Each tone states its light and dark colours explicitly rather than leaning on
 * an alpha fill over an unknown background — a `/15` tint that looks right on
 * the dark surface washes out to nearly nothing on white. Light values are
 * 600-weight text on a 50-weight ground, which clears 4.5:1; dark values are
 * 300/400-weight text on a 500/15 tint.
 */
type Tone = "critical" | "high" | "medium" | "neutral" | "accent" | "muted";

/* Flat tints with a hairline ring, matching the Missed Calls chips. The heavier
   bordered fill this used to be is what made a row of them read as dark blocks. */
const PILL: Record<Tone, string> = {
  critical: "border-red-200 bg-red-50 text-red-700 ring-red-500/10 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-400 dark:ring-red-400/10",
  high:     "border-amber-200 bg-amber-50 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-400 dark:ring-amber-400/10",
  medium:   "border-slate-200 bg-slate-50 text-slate-600 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  neutral:  "border-slate-200 bg-slate-50 text-slate-600 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  accent:   "border-emerald-200 bg-emerald-50 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10",
  muted:    "border-slate-200 bg-white text-slate-500 ring-slate-500/5 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text3 dark:ring-white/5",
};

/** The bar and number colours that go with each tone, for the KPI tiles. */
const TONE_INK: Record<Tone, { text: string; bar: string; edge: string }> = {
  critical: { text: "text-red-600 dark:text-red-400",       bar: "bg-red-500",     edge: "bg-red-500" },
  high:     { text: "text-amber-600 dark:text-amber-400",   bar: "bg-amber-500",   edge: "bg-amber-500" },
  medium:   { text: "text-indigo-600 dark:text-indigo-400", bar: "bg-indigo-500",  edge: "bg-indigo-500" },
  neutral:  { text: "text-slate-900 dark:text-dark-text",   bar: "bg-slate-400 dark:bg-slate-500", edge: "bg-slate-400 dark:bg-slate-600" },
  accent:   { text: "text-emerald-600 dark:text-emerald-400", bar: "bg-emerald-500", edge: "bg-emerald-500" },
  muted:    { text: "text-slate-600 dark:text-dark-text2",  bar: "bg-slate-300 dark:bg-slate-600", edge: "bg-slate-300 dark:bg-slate-600" },
};

const PRIORITY_TONE: Record<string, Tone> = {
  critical: "critical", high: "high", medium: "medium",
};

function toneOf(level: string): Tone {
  return PRIORITY_TONE[level] ?? "neutral";
}

/** The one chip used across the whole page. `size` exists because a column
 *  header sits at 9px uppercase and a row value at 10-11px sentence case — the
 *  same component, not two that drift apart. */
function Pill({ tone = "neutral", size = "md", className = "", children }: {
  tone?: Tone; size?: "sm" | "md"; className?: string; children: React.ReactNode;
}) {
  const scale = size === "sm"
    ? "px-1.5 py-0.5 text-[9px] tracking-[0.07em]"
    : "px-2 py-[3px] text-[10px]";
  return (
    <span className={`inline-flex max-w-full items-center gap-1 truncate rounded-md border font-semibold leading-none ring-1 ring-inset shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ${scale} ${PILL[tone]} ${className}`}>
      {children}
    </span>
  );
}

/* ── column headers ───────────────────────────────────────────
 * The same heading the Missed Calls tab and the Products sheet use, so the
 * three tables read as one system: a rectangular chip with a flat tint, a
 * hairline ring and a one-pixel highlight along its top edge. No gradient and
 * no drop shadow — those are what made this sheet sit heavier than the others.
 *
 * Colour follows meaning, not decoration. Priority is the risk, Handled by is
 * ownership, and the column being sorted turns indigo the way it does on Missed
 * Calls. The remaining three stay slate: colouring all six made a rainbow that
 * told the reader nothing and darkened the whole header band.
 */
const HEAD_PILL =
  "relative inline-flex items-center justify-center whitespace-nowrap rounded-md border px-2.5 py-1 " +
  "text-[10px] font-semibold uppercase tracking-wide ring-1 ring-inset transition-colors duration-150 " +
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]";

type HeadTone = "risk" | "order" | "issue" | "step" | "owner" | "date" | "slate" | "active";

/* One tone per column, so the eye finds a heading by colour before it reads the
   word — the same system the Wholesale OOS sheet uses, so the two operational
   sheets in this app read as one product. Sorting overrides with the active
   indigo, which is the only state a heading carries. */
const HEAD_TONE: Record<HeadTone, string> = {
  risk:   "border-red-200 bg-red-50 text-red-700 ring-red-500/10 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-400 dark:ring-red-400/10",
  order:  "border-slate-300 bg-slate-100 text-slate-700 ring-slate-500/10 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  issue:  "border-violet-200 bg-violet-50 text-violet-700 ring-violet-500/10 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/10",
  step:   "border-teal-200 bg-teal-50 text-teal-700 ring-teal-500/10 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/10",
  owner:  "border-emerald-200 bg-emerald-50 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10",
  date:   "border-sky-200 bg-sky-50 text-sky-700 ring-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
  slate:  "border-slate-200 bg-slate-50 text-slate-600 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  active: "border-indigo-200 bg-indigo-50 text-indigo-700 ring-indigo-500/10 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-400 dark:ring-indigo-400/10",
};

/* The grid. Hairlines at 30% rather than solid rules — a full-strength line on
   every cell edge is what turns a table into a heavy cage. */
const GRID =
  "[&_td]:border-r [&_td]:border-slate-200/60 [&_td:last-child]:border-r-0 " +
  "[&_th]:border-r [&_th]:border-slate-200/60 [&_th:last-child]:border-r-0 " +
  "dark:[&_td]:border-dark-border/30 dark:[&_th]:border-dark-border/30";

type SortKey = "priority" | "order" | "next_step" | "assignee" | "date";
type SortState = { by: SortKey; dir: "asc" | "desc" };

function renderHeadCell({
  label, sortKey, sort, onSort, width = "", align = "center", tone = "slate",
}: {
  label?: string;
  sortKey?: SortKey;
  sort?: SortState;
  onSort?: (key: SortKey) => void;
  width?: string;
  align?: "left" | "center" | "right";
  tone?: HeadTone;
}) {
  const active = sortKey && sort?.by === sortKey;
  const skin = HEAD_TONE[active ? "active" : tone];
  const justify =
    align === "right" ? "justify-end" : align === "center" ? "justify-center" : "justify-start";

  return (
    <th
      scope="col"
      aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`px-2 py-2.5 ${width}`}
    >
      {/* The chip is centred by flex on the cell, which is what actually lines a
          heading up over the centred values in its column. */}
      <span className={`flex items-center ${justify}`}>
        {!label ? (
          <span className="sr-only">Open case</span>
        ) : sortKey && onSort ? (
          <button
            type="button"
            onClick={() => onSort(sortKey)}
            title={`Sort by ${label}`}
            className={`${HEAD_PILL} group/sort !pl-5 !pr-5 cursor-pointer hover:brightness-[1.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${skin}`}
          >
            <span>{label}</span>
            {/* The arrow floats at the chip's right edge so the label stays
                optically centred, and only the sorting column keeps one. */}
            <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2">
              {active
                ? (sort!.dir === "asc" ? <ChevronUp size={10} aria-hidden /> : <ChevronDown size={10} aria-hidden />)
                : (
                  <ChevronsUpDown
                    size={10} aria-hidden
                    className="opacity-0 transition-opacity duration-150 group-hover/sort:opacity-50 group-focus-visible/sort:opacity-50"
                  />
                )}
            </span>
          </button>
        ) : (
          <span className={`${HEAD_PILL} ${skin}`}>{label}</span>
        )}
      </span>
    </th>
  );
}

/** Two letters for the avatar: first and last word where there are two, the
 *  first two letters where there is one. */
function initials(name: string): string {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/* ── assigning from the queue ──────────────────────────────────
 * The Handled by cell is the control, not a read-out: most of the time the
 * whole job is "this one is mine", and making somebody open the case to say so
 * is a step for nothing.
 *
 * The menu renders through a portal at fixed coordinates. Inside the table's
 * own scroller it would be clipped by `overflow: auto` the moment it passed the
 * bottom row.
 */
function AssigneeCell({ row, people, canEdit, onChange }: {
  row: CaseRow;
  people: { name: string; email?: string }[];
  canEdit: boolean;
  onChange: (orderNumber: string, assignment: any) => void;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const current = row.assignment?.assignee || "";
  const orderNumber = row.order_number || "";

  const place = useCallback(() => {
    const box = anchor.current?.getBoundingClientRect();
    if (!box) return;
    const width = 216;
    const left = Math.min(Math.max(8, box.left + box.width / 2 - width / 2), window.innerWidth - width - 8);   // centred on the cell, nudged in at the edges
    const below = window.innerHeight - box.bottom;
    const top = below > 300 ? box.bottom + 6 : Math.max(8, box.top - 6 - Math.min(300, people.length * 34 + 76));
    setAt({ top, left });
  }, [people.length]);

  /* Scrolling used to close the menu, which felt like the page snatching it
     away mid-decision. It now follows its own row, and only leaves when the row
     has actually scrolled out of the sheet. */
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
      // Walk the list with the arrow keys, the way a native select does.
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
        const r: any = await api.setChargebackAssignment(orderNumber, name);
        onChange(orderNumber, r.assignment);
      } else {
        await api.clearChargebackAssignment(orderNumber);
        onChange(orderNumber, null);
      }
      setOpen(false);
    } catch {
      setFailed(true);
    } finally { setBusy(false); }
  }

  if (!canEdit || !orderNumber) {
    return current
      ? <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">{current}</span>
      : <span className="text-[11px] text-slate-400 dark:text-dark-text3">Unassigned</span>;
  }

  return (
    <>
      <button disabled={Boolean(busy)} aria-busy={Boolean(busy)}
        ref={anchor}
        type="button"
        onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={current ? `Handled by ${current}. Press to change.` : "Press to assign somebody"}
        className={`group/assign inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md px-2 py-[3px] text-[11px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
          current
            ? "font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/10"
            : "text-slate-400 hover:bg-slate-50 hover:text-emerald-700 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-emerald-400"
        }`}
      >
        <UserRound size={10} aria-hidden />
        <span className="truncate">{current || "Assign"}</span>
        <ChevronDown
          size={10} aria-hidden
          className="shrink-0 opacity-0 transition-opacity group-hover/assign:opacity-60 group-focus-visible/assign:opacity-60"
        />
      <span className="sr-only">{(busy) ? "Saving…" : ""}</span></button>

      {open && at && createPortal(
        <>
          <div className="fixed inset-0 z-[95]" onClick={() => setOpen(false)} />
          <div
            ref={menu}
            role="listbox"
            aria-label="Choose who handles this case"
            style={{ top: at.top, left: at.left, width: 232 }}
            onClick={e => e.stopPropagation()}
            className="tdo-menu-in fixed z-[96] flex max-h-[300px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_20px_44px_-14px_rgba(15,23,42,0.35)] dark:border-dark-border2 dark:bg-dark-bg2 dark:shadow-[0_20px_44px_-14px_rgba(0,0,0,0.75)]"
          >
            <div className="shrink-0 border-b border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-500 dark:border-dark-border dark:text-dark-text3">
              {current ? "Change who handles this" : "Assign this case"}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {failed && (
                <p className="px-2 py-1.5 text-[11px] text-red-600 dark:text-red-400">That did not save. Try again.</p>
              )}
              {!people.length && (
                <p className="px-2 py-1.5 text-[11px] text-slate-500 dark:text-dark-text3">Nobody to choose from yet.</p>
              )}

              {people.map(person => {
                const on = person.name === current;
                return (
                  <button
                    key={person.email || person.name}
                    type="button" role="option" aria-selected={on} disabled={busy}
                    onClick={() => pick(person.name)}
                    className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                      on
                        ? "bg-emerald-50 dark:bg-emerald-500/15"
                        : "hover:bg-slate-100 dark:hover:bg-dark-bg3"
                    }`}
                  >
                    {/* Initials, so a list of names is scannable by shape as
                        well as by reading it. */}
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

export default function ChargebackRiskPage({
  embedded = false, onLastUpdatedChange, refreshSignal = 0,
  dateFrom = "", dateTo = "", useHostDateRange = false, canEdit = true, canOpenCase = true,
}: Props) {
  const inOrders = Boolean(useContext(OrdersToolbarContext));
  // The host's range wins outright when it is set; the run picker is this
  // view's own fallback and is hidden while the host is driving.
  const hostDriven = useHostDateRange || Boolean(dateFrom || dateTo);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);

  /* The sheet takes whatever is left of the window below it rather than a
     guessed offset, so it fills the display at any zoom, in the embedded tab
     and on the standalone page alike. Measured from its own top edge, and
     re-measured when the window or anything above it moves. */

  /* Rows are handed out a page at a time and the next page is fetched by
     scrolling, so a long queue costs nothing to open. */
  const PAGE = 40;
  const [limit, setLimit] = useState(PAGE);
  const sentinelRef = useRef<HTMLTableRowElement | null>(null);
  const sentinelMobileRef = useRef<HTMLDivElement | null>(null);
  const [focus, setFocus] = useState<Focus>("all");
  const [runDate, setRunDate] = useState<string>("");
  const [openCase, setOpenCase] = useState<CaseRow | null>(null);
  /* Everybody who can be handed a case. Read once for the whole queue rather
     than per row, so opening the menu is instant and 128 rows cost one call. */
  const [people, setPeople] = useState<{ name: string; email?: string }[]>([]);
  /* Urgency is the default because that is the order the queue should be worked
     in. Any column can be sorted from its header, and pressing the active one
     again flips the direction — the Products sheet behaves the same way. */
  const [sort, setSort] = useState<SortState>({ by: "priority", dir: "asc" });

  const toggleSort = useCallback((by: SortKey) => {
    setSort(s => (s.by === by ? { by, dir: s.dir === "asc" ? "desc" : "asc" } : { by, dir: "asc" }));
  }, []);

  const load = useCallback(async (refresh = false) => {
    refresh ? setRefreshing(true) : setLoading(true);
    setError(null);
    try {
      const payload = await api.getChargebackRisk(refresh) as Payload;
      setData(payload);
      onLastUpdatedChange?.(payload.fetched_at ? new Date(payload.fetched_at) : new Date());
    } catch (e: any) {
      setError(e?.message || "Could not read the Chargeback Risk sheet.");
    } finally {
      setLoading(false); setRefreshing(false);
    }
  }, [onLastUpdatedChange]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!canEdit) return;
    api.getChargebackAssignees()
      .then((r: any) => setPeople(r.assignees || []))
      .catch(() => setPeople([]));
  }, [canEdit]);

  // The host's Refresh button. Skipped on first mount, where `load()` above has
  // already read the sheet — otherwise opening the tab costs two reads.
  useEffect(() => {
    if (refreshSignal > 0) load(true);
  }, [refreshSignal]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* The sheet used to measure its own top edge against the window on every
     resize and scroll and set a pixel height. The host now gives it a real
     flex chain (`min-h-0 flex-1` from the tab down to the scroller), so the
     height comes from layout instead of arithmetic — no listeners, no
     ResizeObserver, and nothing to drift when the header wraps. */

  const cases = data?.cases ?? [];

  /* Everything the day range and the search leave standing. The tiles are
     counted from this, and the table is this narrowed by whichever tile is
     pressed — so the figures at the top and the rows below them always describe
     the same set of cases. Tiles that disagreed with the list underneath would
     make both untrustworthy.

     Dates compare as plain `YYYY-MM-DD` strings, which sort correctly and, more
     to the point, never cross a timezone: `new Date("2026-09-01")` is the day
     before for anyone behind UTC. */
  const scoped = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return cases.filter(c => {
      if (hostDriven) {
        if (dateFrom && c.date && c.date < dateFrom) return false;
        if (dateTo && c.date && c.date > dateTo) return false;
      } else if (runDate && c.date !== runDate) {
        return false;
      }
      if (!needle) return true;
      return (
        c.issue.toLowerCase().includes(needle) ||
        (c.order_number_raw || "").toLowerCase().includes(needle) ||
        c.priority.toLowerCase().includes(needle) ||
        (c.assignment?.assignee || "").toLowerCase().includes(needle)
      );
    });
  }, [cases, query, runDate, hostDriven, dateFrom, dateTo]);

  const visible = useMemo(() => {
    const rows = scoped.filter(c => {
      if (focus === "critical") return c.priority_level === "critical";
      if (focus === "attention") return ["critical", "high"].includes(c.priority_level);
      if (focus === "unmatched") return !c.order_resolved;
      return true;
    });

    /* One comparator per column. Every one falls back to urgency then date, so
       two rows that tie on the chosen column still come out in a stable, useful
       order rather than whatever the sheet happened to hold. */
    const byUrgency = (a: CaseRow, b: CaseRow) =>
      a.priority_rank - b.priority_rank || b.date.localeCompare(a.date);

    const value = (c: CaseRow): string | number => {
      switch (sort.by) {
        case "priority":  return c.priority_rank;
        // Unmatched orders sort last whichever way the column is pointed: they
        // are not a number, and pretending they are would scatter them.
        case "order":     return c.order_number ? Number(c.order_number) : Number.MAX_SAFE_INTEGER;
        case "next_step": return (c.next_step || "").toLowerCase();
        case "assignee":  return (c.assignment?.assignee || "~").toLowerCase();
        case "date":      return c.date || "";
      }
    };

    const dir = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = value(a), vb = value(b);
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return byUrgency(a, b);
    });
  }, [scoped, focus, sort]);

  /* Counted from the cases on screen, not from the server's whole-sheet totals,
     which is what makes the day filter mean something rather than decorate the
     page. */
  const totals = useMemo(() => {
    const level = (l: string) => scoped.filter(c => c.priority_level === l).length;
    return {
      cases: scoped.length,
      critical: level("critical"),
      high: level("high"),
      unresolved_orders: scoped.filter(c => !c.order_resolved).length,
      runs: new Set(scoped.map(c => c.date).filter(Boolean)).size,
    };
  }, [scoped]);

  /* When a case is assigned inside the drawer, the change is folded into the
     list here rather than re-read from the server: the sheet has not changed,
     only our own note of who is handling it. */
  /* Any change to what is being shown starts the queue again from the top. */
  useEffect(() => { setLimit(PAGE); }, [query, focus, runDate, sort, dateFrom, dateTo, cases.length]);

  const paged = useMemo(() => visible.slice(0, limit), [visible, limit]);
  const hasMore = paged.length < visible.length;

  /* A sentinel sits just past the last drawn row — one inside the table's own
     scroller, one at the foot of the mobile card list. Whichever of the two is
     actually laid out will report, and seeing it appends the next page.
     `rootMargin` asks for it early enough that a fast scroll never lands on
     empty space. */
  useEffect(() => {
    if (!hasMore || typeof IntersectionObserver === "undefined") return;
    const nodes = [sentinelRef.current, sentinelMobileRef.current].filter(Boolean) as Element[];
    if (!nodes.length) return;
    const observers = nodes.map(node => {
      const io = new IntersectionObserver(
        entries => { if (entries.some(e => e.isIntersecting)) setLimit(n => n + PAGE); },
        { root: node.closest("[data-sheet-scroll]") ?? null, rootMargin: "400px 0px" },
      );
      io.observe(node);
      return io;
    });
    return () => observers.forEach(io => io.disconnect());
  }, [hasMore, paged.length]);

  const applyAssignment = useCallback((orderNumber: string, assignment: any) => {
    setData(d => d && ({
      ...d,
      cases: d.cases.map(c => (c.order_number === orderNumber ? { ...c, assignment } : c)),
    }));
    setOpenCase(c => (c && c.order_number === orderNumber ? { ...c, assignment } : c));
  }, []);

  const tiles: {
    key: Focus; label: string; value: number;
    tone: Tone; icon: React.ElementType;
  }[] = data ? [
    {
      key: "all", label: "Cases in queue", value: totals.cases,
      tone: "neutral", icon: Layers,
    },
    {
      key: "critical", label: "Review now", value: totals.critical,
      tone: "critical", icon: Flame,
    },
    {
      key: "attention", label: "Contact today", value: totals.critical + totals.high,
      tone: "high", icon: PhoneCall,
    },
    {
      key: "unmatched", label: "No order matched", value: totals.unresolved_orders,
      tone: "muted", icon: CircleHelp,
    },
  ] : [];

  /* The sheet's own tool bar. It is part of the sheet card rather than a row of
     its own above it — a separate row left a band of empty page beside a single
     search icon. Closed, the search is one button at the right edge; it opens
     leftwards into the bar's free space. */
  const filters = (<OrdersFilters><div className="orders-filter-row flex flex-wrap items-center gap-2">      {/* Closed, this is a plain square button; open, it is the input itself.
          Swapping the element rather than shrinking one keeps the magnifier on
          whole pixels — a half-pixel transform is what made it look smeared. */}
      {inOrders || searchOpen || query ? (
        <div className="relative flex items-center">
          <label htmlFor="cb-search" className="sr-only">Search cases</label>
          <Search size={16} aria-hidden className="pointer-events-none absolute left-3 text-slate-400 dark:text-dark-text3" />
          <input
            id="cb-search"
            autoFocus={!inOrders}
            type="search"
            className="input-field h-[32px] w-[min(320px,58vw)] !pl-9 text-[11px]"
            placeholder="Search orders, problems or people"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onBlur={() => { if (!query.trim()) setSearchOpen(false); }}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          title="Search cases"
          aria-label="Search cases"
          className="flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:border-slate-300 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:hover:text-dark-text"
        >
          <Search size={16} aria-hidden />
        </button>
      )}

      {/* The host's date picker replaces this one when there is a host, so the
          page never shows two day filters that could disagree. */}
      {!hostDriven && !!data?.facets.dates.length && (
        <>
          <label htmlFor="cb-run" className="sr-only">Filter by audit run</label>
          <select
            id="cb-run" className="input-field h-[32px] cursor-pointer !py-0 text-[11px] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            value={runDate} onChange={e => setRunDate(e.target.value)}
          >
            <option value="">All runs</option>
            {data.facets.dates.map(d => <option key={d} value={d}>{shortDate(d)}</option>)}
          </select>
        </>
      )}

</div></OrdersFilters>);
  const tools = (
    <div className={`flex shrink-0 flex-wrap items-center justify-end gap-2 ${inOrders ? "" : "border-b border-slate-200 px-2 py-1.5 dark:border-dark-border"}`}>
      {!inOrders && filters}
      {/* One Refresh for the page. Embedded, that is the host's button at the
          top, which reaches this view through `refreshSignal`. */}
      {(!embedded || inOrders) && (
        <button aria-busy={Boolean(refreshing)}
          type="button"
          className="btn-secondary inline-flex h-[32px] cursor-pointer items-center gap-1.5 text-[11px] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          onClick={() => load(true)} disabled={refreshing}
        >
          <RefreshCw size={13} aria-hidden />
          {refreshing ? "Refreshing" : "Refresh"}
        </button>
      )}

      {embedded && !inOrders && refreshing && (
        <Pill tone="muted" className="h-[32px] !px-2.5">
          <RefreshCw size={11} aria-hidden /> Refreshing
        </Pill>
      )}
    </div>
  );

  return (
    <div className={`flex h-full min-h-0 w-full flex-col gap-3 ${embedded && !inOrders ? "" : "p-4 sm:p-5"}`}>
      {inOrders && <OrdersToolbar>{tools}</OrdersToolbar>}
      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-dark-accent/25 bg-dark-accent/10 text-dark-accent">
              <ShieldAlert size={17} />
            </span>
            <div>
              <PanelTitle className="text-xl font-bold leading-tight text-dark-text">Chargeback Risk</PanelTitle>
              <p className="text-[11px] text-dark-text3">
                Customers who may dispute a charge — worked before they do.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── the four figures, which are also the filters ──
          Each is a button, and the pressed one narrows the list below. The share
          bar under every number shows that figure against the whole queue, so a
          count reads as a proportion without anybody doing the division. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {<PageLoadingBoundary loading={Boolean(loading && !data)} compact className="col-span-full" skeleton={<PageSkeleton name="ChargebackRisk" variant="detail" className="!min-h-0 !h-auto"><div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"><SkCardGrid count={4} columns={4} cardHeight={92} className="col-span-full !grid-cols-1 sm:!grid-cols-2 xl:!grid-cols-4" /></div></PageSkeleton>}>{<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{tiles.map(t => {
              const on = focus === t.key;
              const ink = TONE_INK[t.tone];
              const share = totals.cases ? Math.round((t.value / totals.cases) * 100) : 0;
              return (
                <button
                  key={t.key} type="button"
                  onClick={() => setFocus(on && t.key !== "all" ? "all" : t.key)}
                  aria-pressed={on}
                  aria-label={`${t.label}: ${t.value} cases. ${on ? "Filter on, press to clear." : "Press to filter."}`}
                  className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-dark-bg2 p-3 pl-4 text-left transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-dark-bg ${
                    on
                      ? "border-indigo-400 shadow-sm dark:border-indigo-500/60"
                      : "border-slate-200 hover:border-slate-300 dark:border-dark-border dark:hover:border-dark-border2"
                  }`}
                >
                  {/* The tone lives on a left edge rather than in the card fill,
                      so four tiles side by side stay one calm row. */}
                  <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${ink.edge} ${on ? "opacity-100" : "opacity-60 group-hover:opacity-100"} transition-opacity duration-200`} />

                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-dark-text2">
                      <t.icon size={12} className={ink.text} aria-hidden />
                      {t.label}
                    </span>
                    {on && <Pill tone="medium" size="sm">ON</Pill>}
                  </div>

                  <div className="mt-2 flex items-baseline gap-2">
                    <span className={`text-xl font-bold leading-none tabular-nums ${ink.text}`}>
                      {t.value}
                    </span>
                    {t.key !== "all" && totals.cases > 0 && (
                      <span className="text-[11px] font-semibold tabular-nums text-slate-500 dark:text-dark-text3">
                        {share}%
                      </span>
                    )}
                  </div>

                  {/* Share of the whole queue. Never the only signal — the
                      percentage is written next to the number as well. */}
                  <div className="mt-2.5 h-1 w-full overflow-hidden rounded-sm bg-slate-200 dark:bg-dark-bg3" aria-hidden>
                    <span
                      className={`block h-full rounded-sm ${ink.bar} transition-[width] duration-300`}
                      style={{ width: `${t.key === "all" ? 100 : share}%` }}
                    />
                  </div>

                </button>
              );
            })}</div>}</PageLoadingBoundary>}
      </div>

      {data?.stale && (
        <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          Showing the last copy that loaded — the sheet could not be reached just now.
        </p>
      )}

      {/* ── the queue ── */}
      {error && data && <div role="alert" className="flex items-center justify-between gap-3 text-xs text-dark-text2"><span>{error}</span><button type="button" disabled={loading || refreshing} onClick={() => void load()} className="btn-secondary text-xs">Retry</button></div>}
      <PageLoadingBoundary scope={embedded ? "local" : "page"} skeletonKey="chargeback_risk" contentOnly name="Chargeback Risk" loading={loading && !data} error={Boolean(error)}>
      {error && !data ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-dark-bg2 py-14 text-center dark:border-dark-border">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-400">
            <AlertTriangle size={18} aria-hidden />
          </span>
          <p className="max-w-sm px-4 text-[11px] leading-relaxed text-slate-700 dark:text-dark-text2">{error}</p>
          <button type="button" disabled={loading} className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" onClick={() => load()}>Try again</button>
        </div>
      ) : (
        <PC.Provider panelKey={embedded ? "customer_service.chargeback" : "chargeback_risk"} pinScope="queue" baseVisibility>
        {!visible.length && <div className="flex flex-col items-center gap-2 rounded-xl border border-slate-200 bg-dark-bg2 py-14 text-center dark:border-dark-border md:hidden">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3">
            <Inbox size={18} aria-hidden />
          </span>
          <p className="text-[12px] font-semibold text-slate-800 dark:text-dark-text2">
            {cases.length ? "Nothing matches those filters" : "No cases on the sheet"}
          </p>
          <p className="max-w-sm px-4 text-[11px] leading-relaxed text-slate-500 dark:text-dark-text3">
            {cases.length
              ? hostDriven
                ? "Nothing in these dates. Widen the range at the top, or clear the search."
                : "Clear the search, or pick another run."
              : "The audit has not flagged any cases yet."}
          </p>
        </div>}
          {/* Desktop: one row per case. Scrolls inside its own container, so a
              long issue summary can never push the page sideways. */}
          <div className="hidden min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-dark-border dark:bg-dark-bg2 dark:shadow-none md:flex">
            {/* Inset from the card edge: the search sat flush on its corner (tester BUG-192). */}
            {inOrders ? <div className="px-3 pt-3">{filters}</div> : tools}
            <div className="flex justify-end border-b border-slate-200 px-3 py-2 empty:hidden dark:border-dark-border"><OrdersToolbar><PC.Pinned /><PC.MasterToolbar /></OrdersToolbar></div>
            {/* The sheet's own scroller is the ONLY one on this view: the card is
                measured to end at the window's bottom edge, so the page behind
                it has nothing left to scroll. `overscroll-contain` keeps a
                wheel that reaches the last row from chaining into whatever is
                hosting the tab. */}
            <div data-sheet-scroll className="min-h-[320px] flex-1 overflow-auto overscroll-contain">
              <ColorableTable id="ChargebackRiskPage-1"><table
                className={`w-full min-w-[900px] border-separate border-spacing-0 text-left ${GRID}`}
              >
                <thead className="sticky top-0 z-10 bg-dark-bg2">
                  <tr className="border-b-2 border-dark-border">
                    <PC.Headers>
                      {renderHeadCell({ tone: "risk", label: "Priority", sortKey: "priority", sort, onSort: toggleSort, width: "w-[9%]" })}
                      {renderHeadCell({ tone: "order", label: "Order", sortKey: "order", sort, onSort: toggleSort, width: "w-[11%]" })}
                      {renderHeadCell({ tone: "issue", label: "The problem", width: "w-[38%]" })}
                      {renderHeadCell({ tone: "step", label: "Next step", sortKey: "next_step", sort, onSort: toggleSort, width: "w-[13%]" })}
                      {renderHeadCell({ tone: "owner", label: "Handled by", sortKey: "assignee", sort, onSort: toggleSort, width: "w-[15%]" })}
                      {renderHeadCell({ tone: "date", label: "Found", sortKey: "date", sort, onSort: toggleSort, width: "w-[10%]" })}
                    </PC.Headers>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dark-border/50">
                  {!visible.length && (
                    <tr>
                      <PC.Span>
                        <td colSpan={6} className="py-14 text-center">
                          <p className="text-[12px] font-semibold text-slate-800 dark:text-dark-text2">
                            {cases.length ? "Nothing matches those filters" : "No cases on the sheet"}
                          </p>
                          <p className="mx-auto mt-1 max-w-sm px-4 text-[11px] leading-relaxed text-slate-500 dark:text-dark-text3">
                            {cases.length
                              ? hostDriven
                                ? "Nothing in these dates. Widen the range at the top, or clear the search."
                                : "Clear the search, or pick another run."
                              : "The audit has not flagged any cases yet."}
                          </p>
                        </td>
                      </PC.Span>
                    </tr>
                  )}
                  {paged.map(c => (
                    <tr
                      key={c.id}
                      tabIndex={0}
                      role="button"
                      aria-label={`Open case for ${c.order_resolved ? `order ${c.order_number}` : "an unmatched order"}`}
                      onClick={() => { if (canOpenCase) setOpenCase(c); }}
                      onKeyDown={e => {
                        if (canOpenCase && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpenCase(c); }
                      }}
                      className="group cursor-pointer transition-colors duration-150 hover:bg-dark-bg3/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 h-10"
                    >
                      <PC.Cells rowId={c.id}>
                      <td className="px-2 py-2 text-center align-middle">
                        <Pill tone={toneOf(c.priority_level)}>{c.priority}</Pill>
                      </td>

                      <td className="whitespace-nowrap px-2 py-2 text-center align-middle">
                        {c.order_resolved ? (
                          <span className="inline-flex items-center rounded-md border border-slate-300 bg-slate-100 px-2 py-1 font-mono text-[12px] font-bold tabular-nums leading-none text-slate-800 ring-1 ring-inset ring-slate-500/10 transition-colors group-hover:border-indigo-300 group-hover:bg-indigo-50 group-hover:text-indigo-700 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text dark:ring-white/5 dark:group-hover:border-indigo-500/40 dark:group-hover:bg-indigo-500/15 dark:group-hover:text-indigo-300">
                            {c.order_number}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold leading-none text-slate-500 ring-1 ring-inset ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3 dark:ring-white/5">
                            <CircleHelp size={10} aria-hidden /> Not matched
                          </span>
                        )}
                      </td>

                      <td className="px-2 py-2 text-center align-middle">
                        <span className="line-clamp-2 text-[12px] leading-relaxed text-slate-700 dark:text-dark-text2">
                          {c.issue || "—"}
                        </span>
                      </td>

                      {/* The next step took the priority's colour, so every row
                          carried the same tint twice. Once is enough. */}
                      <td className="whitespace-nowrap px-2 py-2 text-center align-middle">
                        {c.next_step
                          ? (
                            <span className="inline-flex max-w-full items-center truncate rounded-md border border-teal-200 bg-teal-50 px-2 py-1 text-[11px] font-semibold leading-none text-teal-700 ring-1 ring-inset ring-teal-500/10 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/10">
                              {c.next_step}
                            </span>
                          )
                          : <span className="text-[11px] text-slate-400 dark:text-dark-text3">—</span>}
                      </td>

                      <td className="whitespace-nowrap px-2 py-2 text-center align-middle">
                        <AssigneeCell row={c} people={people} canEdit={canEdit} onChange={applyAssignment} />
                      </td>

                      <td className="whitespace-nowrap px-2 py-2 text-center align-middle">
                        <span className="text-[11px] tabular-nums text-slate-500 dark:text-dark-text3">{shortDate(c.date)}</span>
                      </td>


                      </PC.Cells>
                    </tr>
                  ))}

                  {<TableLoadingBoundary loading={Boolean(hasMore)} colSpan={6} rowRef={sentinelRef} skeleton={<PageSkeleton name="More chargeback orders" variant="detail" className="!min-h-0 !h-auto"><div className="flex w-full items-center gap-4 py-3"><SkBlock width="18%" height={10} /><SkBlock width="32%" height={10} /><SkBlock width="24%" height={10} /><SkBlock width="18%" height={22} /></div></PageSkeleton>} />}
                </tbody>
              </table></ColorableTable>
            </div>
          </div>

          {/* Mobile: the same cases as cards. A six-column table on a phone is
              a horizontal scroll nobody wins. */}
          <div className="space-y-2.5 md:hidden">
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-dark-bg2 dark:border-dark-border">
              {inOrders ? <div className="px-3 pt-3">{filters}</div> : tools}
            </div>
            {paged.map(c => (
              <button
                key={c.id} type="button" onClick={() => { if (canOpenCase) setOpenCase(c); }}
                aria-label={`Open case for ${c.order_resolved ? `order ${c.order_number}` : "an unmatched order"}`}
                className="relative w-full cursor-pointer overflow-hidden rounded-xl border border-slate-200 bg-dark-bg2 p-3.5 pl-4 text-left transition-colors duration-150 hover:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border dark:hover:border-dark-border2"
              >
                <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${TONE_INK[toneOf(c.priority_level)].edge}`} />

                <div className="flex flex-wrap items-center gap-1.5">
                  <Pill tone={toneOf(c.priority_level)}>{c.priority}</Pill>
                  {c.next_step && <Pill tone={toneOf(c.priority_level)}>{c.next_step}</Pill>}
                  <Pill tone="muted" className="ml-auto">{shortDate(c.date)}</Pill>
                </div>

                <p className="mt-2.5 text-[13px] font-bold tabular-nums text-slate-900 dark:text-dark-text">
                  {c.order_resolved ? `#${c.order_number}` : "Order not matched"}
                </p>

                <p className="mt-1 line-clamp-3 text-[11px] leading-relaxed text-slate-600 dark:text-dark-text3">
                  {c.issue || "—"}
                </p>

                <div className="mt-2.5">
                  <span onClick={e => e.stopPropagation()}>
                    <AssigneeCell row={c} people={people} canEdit={canEdit} onChange={applyAssignment} />
                  </span>
                </div>
              </button>
            ))}

            <div ref={sentinelMobileRef}><PageLoadingBoundary loading={hasMore} compact skeleton={<PageSkeleton name="More chargeback orders" variant="detail" className="!min-h-0 !h-auto"><SkCardGrid count={1} columns={1} cardHeight={90} /></PageSkeleton>}>{null}</PageLoadingBoundary></div>
          </div>

          <p className="px-0.5 text-right text-[10px] text-slate-500 dark:text-dark-text3">
            <span className="font-semibold tabular-nums text-slate-700 dark:text-dark-text2">{visible.length}</span>
            {visible.length === cases.length
              ? " cases"
              : <> of <span className="tabular-nums">{cases.length}</span> cases shown</>}
          </p>
        </PC.Provider>
      )}

      </PageLoadingBoundary>
      {openCase && canOpenCase && (
        <ChargebackCaseDrawer
          caseRow={openCase}
          canEdit={canEdit}
          onClose={() => setOpenCase(null)}
          onAssignmentChange={applyAssignment}
        />
      )}
    </div>
  );
}
