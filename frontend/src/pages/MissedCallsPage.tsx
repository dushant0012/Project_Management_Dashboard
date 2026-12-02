import { PanelTitle } from "../components/products/PanelTitle";
import { ColumnVisibilityMenu } from "../components/table/ColumnVisibilityMenu";
import ColorableTable from "../components/table/ColorableTable";
import { Component, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";

import { PhoneMissed, PhoneIncoming, PhoneForwarded, RefreshCw, AlertTriangle, BarChart3, LineChart as LineIcon, AreaChart as AreaIcon, X, ArrowUp, ArrowDown, Info, CalendarRange, Table2, BookOpen, Clock } from "lucide-react";
import {
  Area, Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from "recharts";
import { api } from "../lib/api";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";

/* ── Missed Calls ──────────────────────────────────────────────
 * A weekly read of the Ooma call export. Analysis only — nothing is assigned
 * or ticked off here, so the page answers three questions and stops:
 *
 *   1. How many calls came in, and how many did we miss?
 *   2. Which days are we losing them on?
 *   3. When we miss one, do we ever call back?
 *
 * The sheet is the source of truth. The table's columns come from the sheet's
 * own header row rather than a hard-coded list, so a column added to the sheet
 * appears here on the next refresh.
 *
 * The rule that shapes the filtering below: **the tiles, the charts and the
 * table always describe the same set of days.** A filter that changed the table
 * but left week-totals sitting above it would have the page quietly contradict
 * itself, which is worse than having no filter at all.
 */

interface Props {
  /** Set when the view is rendered inside another page's tab (Customer Service).
   *  Drops the page padding, the scroll container and the <h1>, all of which the
   *  host already provides — nesting them gives a second scrollbar and a
   *  duplicate title. */
  embedded?: boolean;
  /** Reports when the sheet was last read, so the host page can show it on its
   *  own Connection Sheet tab. Same contract as `TicketLogTable`. */
  onLastUpdatedChange?: (d: Date | null) => void;
  /** Day range from the host page's date picker, as `YYYY-MM-DD`.
   *
   *  When the host supplies one it becomes the only day filter and this view
   *  hides its own From/To. Two day pickers on one screen — one at the top of
   *  Customer Service, one inside the tab — is the kind of thing that makes a
   *  reader distrust both. Standalone, with no host, the view keeps its own. */
  dateFrom?: string;
  dateTo?: string;
  /** Increment to force a re-read. Lets the host's Refresh button drive this
   *  view, so the tab does not need a second Refresh of its own. */
  refreshSignal?: number;
}

type ColType = "date" | "number" | "percent" | "text";

type Column = { key: string; label: string; type: ColType; derived: boolean };

/** Rows are shaped by the sheet, so values are read by key rather than by a
 *  fixed field list. `date` is the one column always present. */
type DailyRow = { date: string } & Record<string, string | number | undefined>;

type Totals = {
  inbound: number | null; outbound: number | null; missed: number | null;
  returned: number | null; answered: number | null; answer_rate: number | null;
  missed_rate: number | null; return_rate: number | null;
  return_rate_text: string; avg_return_time: string;
};

type Payload = {
  title: string;
  source_export: string;
  coverage: { text: string; start: string | null; end: string | null; records: number | null };
  summary: { metric: string; value: string; count: number | null; definition: string }[];
  totals: Totals;
  columns: Column[];
  daily: DailyRow[];
  highlights: {
    busiest_day: string | null; busiest_day_inbound: number | null;
    worst_day: string | null; worst_day_missed: number | null;
  };
  notes: string;
  sheet_url: string;
  fetched_at: string;
  cached?: boolean;
  stale?: boolean;
  age_seconds?: number;
  revalidating?: boolean;
};

/* Two validated palettes, one per theme — the dark set is chosen, never an
 * automatic flip of the light one. `#10b981` sits outside the dark lightness
 * band, which is why dark steps down to `#059669`. */
const PALETTE = {
  light: { answered: "#10b981", missed: "#ef4444", rate: "#4f46e5" },
  dark:  { answered: "#059669", missed: "#ef4444", rate: "#6366f1" },
};

function useChartPalette() {
  const read = () => {
    if (typeof document === "undefined") return PALETTE.dark;
    const el = document.documentElement;
    const explicit = el.getAttribute("data-theme");
    const isLight = explicit ? explicit === "light" : el.classList.contains("light");
    return isLight ? PALETTE.light : PALETTE.dark;
  };
  const [palette, setPalette] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setPalette(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    return () => observer.disconnect();
  }, []);
  return palette;
}

/* Column metadata when the backend does not send any — an older build, or one
 * that has not been restarted since `columns` was added. Without this the table
 * and both charts silently render empty, which is exactly how they disappeared
 * the first time. The view must degrade to the previous behaviour, never to a
 * blank panel. */
const FALLBACK_COLUMNS: Column[] = [
  { key: "date",        label: "Date",            type: "date",    derived: false },
  { key: "inbound",     label: "Inbound",         type: "number",  derived: false },
  { key: "outbound",    label: "Outbound",        type: "number",  derived: false },
  { key: "answered",    label: "Answered",        type: "number",  derived: true  },
  { key: "missed",      label: "Missed",          type: "number",  derived: false },
  { key: "returned",    label: "Returned missed", type: "number",  derived: false },
  { key: "missed_rate", label: "Missed %",        type: "percent", derived: true  },
];

type ChartMode = "bar" | "line" | "area";
const CHART_MODES: { key: ChartMode; label: string; icon: React.ElementType }[] = [
  { key: "bar",  label: "Bars",  icon: BarChart3 },
  { key: "line", label: "Line",  icon: LineIcon },
  { key: "area", label: "Area",  icon: AreaIcon },
];

/* One date format for the whole page. The table used to print `2026-08-16`
 * while the charts said `Sat 16` — the same day in two formats, which reads as
 * two different things. */
const parseDay = (iso: string) => new Date(`${iso}T00:00:00`);

const dayLabel = (iso: string) => {
  const d = parseDay(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
};

/** Full form, for the filter dropdowns where a date stands alone. */
const fullDate = (iso: string) => {
  const d = parseDay(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", year: "numeric" });
};

/** Table form. Short enough that seven columns still fit without a horizontal
 *  scroll, long enough to name the weekday — which is the thing a reader is
 *  actually scanning for in a week of call data. */
const rowDate = (iso: string) => {
  const d = parseDay(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
};

/* ── Instant open ──────────────────────────────────────────────
 * Stale-while-revalidate on the client, mirroring what the route already does
 * on the server. Two layers, because they solve different waits:
 *
 *   1. A module-level variable. Switching Customer Service tabs unmounts this
 *      component, so without it every return trip re-requests and shows a
 *      spinner for data that has not changed.
 *   2. sessionStorage, so the first open after a page reload paints from the
 *      last copy this tab held instead of an empty panel.
 *
 * Either way the network request still goes out; it just stops being something
 * the reader waits on. `CACHE_MAX_AGE` bounds how old a copy may be before it is
 * treated as no better than nothing — a weekly report can be minutes stale
 * without misleading anyone, but not hours.
 */
/* Bump this whenever `Payload` changes shape. A copy cached under an older
 * shape is dropped rather than fed to a component compiled against the new one. */
const CACHE_KEY = "missedCalls:v2";
const CACHE_MAX_AGE = 30 * 60 * 1000;

let memoryCache: { at: number; payload: Payload } | null = null;

function readCache(): Payload | null {
  const fresh = (c: { at: number; payload: Payload } | null) =>
    c && Date.now() - c.at < CACHE_MAX_AGE ? c.payload : null;

  const fromMemory = fresh(memoryCache);
  if (fromMemory) return fromMemory;

  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; payload: Payload };
    const payload = normalise(parsed?.payload);
    if (!payload) return null;
    const entry = { at: parsed.at, payload };
    const value = fresh(entry);
    if (value) memoryCache = entry;
    return value;
  } catch {
    // A private window, cleared storage, or a payload shape that no longer
    // parses. Losing the cache is never worth breaking the page over.
    return null;
  }
}

const EMPTY_TOTALS: Totals = {
  inbound: null, outbound: null, missed: null, returned: null, answered: null,
  answer_rate: null, missed_rate: null, return_rate: null,
  return_rate_text: "", avg_return_time: "",
};

/* Guarantee the shape once, on the way in, so nothing downstream has to defend
 * itself. This is not belt-and-braces: `data?.totals.inbound` only guards `data`
 * — a payload that reaches the component without `totals`, `summary` or
 * `coverage` throws, React unmounts the subtree, and the tab renders as a blank
 * panel with no error on screen. A partial response, a cache written by an older
 * build, or a proxy returning something unexpected are all enough to trigger it.
 */
function normalise(raw: Partial<Payload> | null | undefined): Payload | null {
  if (!raw || typeof raw !== "object") return null;
  return {
    title: raw.title ?? "Missed Calls",
    source_export: raw.source_export ?? "",
    coverage: raw.coverage ?? { text: "", start: null, end: null, records: null },
    summary: Array.isArray(raw.summary) ? raw.summary : [],
    totals: { ...EMPTY_TOTALS, ...(raw.totals ?? {}) },
    columns: Array.isArray(raw.columns) ? raw.columns : [],
    daily: Array.isArray(raw.daily) ? raw.daily : [],
    highlights: raw.highlights ?? {
      busiest_day: null, busiest_day_inbound: null, worst_day: null, worst_day_missed: null,
    },
    notes: raw.notes ?? "",
    sheet_url: raw.sheet_url ?? "",
    fetched_at: raw.fetched_at ?? new Date().toISOString(),
    cached: raw.cached,
    stale: raw.stale,
    age_seconds: raw.age_seconds,
    revalidating: raw.revalidating,
  };
}

function writeCache(payload: Payload) {
  const entry = { at: Date.now(), payload };
  memoryCache = entry;
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(entry));
  } catch {
    /* quota or a blocked store — the in-memory copy still stands */
  }
}

/** Drop the client cache. The host calls this from its own Refresh button so
 *  that "refresh" means the same thing on this tab as on every other one, even
 *  when this view is not currently mounted to receive `refreshSignal`. */
export function clearMissedCallsCache() {
  memoryCache = null;
  try { sessionStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
}

const fmt = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString());

/** The sheet writes durations in full — "0d 0h 31m". Drop the leading zero units
 *  so a half-hour reads as "31m" rather than making the reader parse past two
 *  zeroes to find the only number that matters. */
const tidyDuration = (text: string) => {
  const trimmed = (text || "").trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/\s+/);
  while (parts.length > 1 && /^0[a-z]$/i.test(parts[0])) parts.shift();
  return parts.join(" ");
};

const num = (v: unknown): number | null => (typeof v === "number" ? v : null);

// ── Stat tile ─────────────────────────────────────────────────
const TILE_TONES = {
  indigo:  "border-indigo-500/30 bg-indigo-500/10 text-indigo-400",
  emerald: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
  red:     "border-red-500/30 bg-red-500/10 text-red-400",
} as const;

function StatTile({ label, value, caption, icon: Icon, tone }: {
  label: string; value: string; caption: string;
  icon: React.ElementType; tone: keyof typeof TILE_TONES;
}) {
  return (
    <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[9px] font-bold uppercase tracking-[0.09em] text-dark-text3">{label}</span>
        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${TILE_TONES[tone]}`}>
          <Icon size={12} />
        </span>
      </div>
      <div className="mt-2.5 text-[26px] font-bold leading-none tabular-nums text-dark-text">{value}</div>
      <div className="mt-2 text-[10px] leading-relaxed text-dark-text3">{caption}</div>
    </div>
  );
}

function ChartTooltip({ active, payload, label, suffix = "" }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-dark-border2 bg-dark-bg2 px-3 py-2 shadow-xl">
      <div className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.08em] text-dark-text3">{label}</div>
      {payload.map((entry: any) => (
        <div key={entry.dataKey} className="flex items-center gap-2 text-[11px]">
          <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: entry.color }} />
          <span className="text-dark-text2">{entry.name}</span>
          <span className="ml-auto font-bold tabular-nums text-dark-text">{entry.value}{suffix}</span>
        </div>
      ))}
    </div>
  );
}

function ModeSwitch({ value, onChange }: { value: ChartMode; onChange: (m: ChartMode) => void }) {
  return (
    <div className="flex shrink-0 items-center gap-0.5 rounded-lg border border-dark-border2 bg-dark-bg3 p-0.5">
      {CHART_MODES.map(m => (
        <button
          key={m.key}
          type="button"
          onClick={() => onChange(m.key)}
          aria-pressed={value === m.key}
          className={`flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-bold transition-colors ${
            value === m.key ? "bg-indigo-500/20 text-indigo-400" : "text-dark-text3 hover:text-dark-text2"
          }`}
        >
          <m.icon size={11} /> {m.label}
        </button>
      ))}
    </div>
  );
}

/* Section heading as a coloured pill.
 *
 * The "spatial" effect is a one-pixel inset highlight along the top edge plus a
 * hairline ring — the pill reads as a raised chip catching light from above.
 * Deliberately not a blur or a glow: those wash out the dark theme, which is
 * the exact complaint that got the previous colour treatment pulled. */
const PILL_TONES = {
  indigo:  "border-indigo-500/40 bg-indigo-500/15 text-indigo-400 ring-indigo-400/10",
  emerald: "border-emerald-500/40 bg-emerald-500/15 text-emerald-400 ring-emerald-400/10",
  red:     "border-red-500/40 bg-red-500/15 text-red-400 ring-red-400/10",
  slate:   "border-dark-border2 bg-dark-bg3 text-dark-text2 ring-white/5",
} as const;

function SectionPill({ icon: Icon, children, tone = "indigo" }: {
  icon?: React.ElementType; children: React.ReactNode; tone?: keyof typeof PILL_TONES;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[10px] font-bold uppercase tracking-[0.08em] shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] ring-1 ring-inset ${PILL_TONES[tone]}`}
    >
      {Icon && <Icon size={11} />}
      {children}
    </span>
  );
}

/* A card surface with the same one-pixel top highlight, so a panel and its pill
 * belong to the same lighting. */
const PANEL =
  "rounded-2xl border border-dark-border bg-dark-bg2 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]";

/* Column colour follows meaning, not decoration: green is what we answered, red
 * is what we lost, everything else stays neutral. Colouring all seven would make
 * the header a rainbow and tell the reader nothing. */
const COLUMN_TONES: Record<string, keyof typeof PILL_TONES> = {
  answered: "emerald",
  missed: "red",
  missed_rate: "red",
};

/** Table column heading. Rectangular (`rounded-md`) and sized to match the
 *  Products dashboard's own sheet headings, so the two tables read as one
 *  system rather than two designs. */
function ColumnPill({ label, tone, derived, children }: {
  label: string; tone: keyof typeof PILL_TONES; derived?: boolean; children?: React.ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-inset ${PILL_TONES[tone]}`}
    >
      {label}
      {/* A dot, not the word "calculated": it marks the column without widening
          every heading, and the header's tooltip spells it out. */}
      {derived && <span className="h-1 w-1 rounded-full bg-current opacity-60" />}
      {children}
    </span>
  );
}

/* Title pill and the mode control only. The explanatory line that used to sit
 * under the title is gone: the chart's own legend and axis already say what it
 * shows, and a row of faded text under every heading is what made the page feel
 * cluttered. */
function ChartCard({ title, tone, mode, onMode, children }: {
  title: string; tone: keyof typeof PILL_TONES;
  mode: ChartMode; onMode: (m: ChartMode) => void; children: React.ReactNode;
}) {
  return (
    <div className={`${PANEL} p-5`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <SectionPill tone={tone}>{title}</SectionPill>
        <ModeSwitch value={mode} onChange={onMode} />
      </div>
      {children}
    </div>
  );
}

/* MUST stay a plain function that is CALLED — never a `<Series/>` component.
 *
 * Recharts discovers what to plot by scanning its own children for `Bar`,
 * `Line` and `Area` element types. Wrapping them in a component of your own
 * makes the child a `Series` element instead, which that scan does not match:
 * the axes, grid and legend still render and the plot comes out empty, with no
 * error anywhere. Calling the function inline keeps the real element as the
 * direct child, so recharts sees it. */
function series({ mode, dataKey, name, color, stackId, radius }: {
  mode: ChartMode; dataKey: string; name: string; color: string;
  stackId?: string; radius?: [number, number, number, number];
}) {
  if (mode === "bar") {
    return (
      <Bar key={dataKey} dataKey={dataKey} name={name} stackId={stackId} fill={color}
        stroke="var(--chart-surface, transparent)" strokeWidth={2} radius={radius}
        isAnimationActive={false} />
    );
  }
  if (mode === "area") {
    // Areas stack, exactly as the bars do: answered and missed are two parts of
    // one day's incoming calls, so the filled height stays "calls received" and
    // switching between Bars and Area does not change what the chart claims.
    // Overlaying them instead would hide the smaller band behind the larger.
    return (
      <Area key={dataKey} type="monotone" dataKey={dataKey} name={name} stackId={stackId}
        stroke={color} strokeWidth={2} fill={color} fillOpacity={0.22}
        dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />
    );
  }
  // A line is the exception: stacked lines silently change what a y-value means,
  // so these overlay.
  return (
    <Line key={dataKey} type="monotone" dataKey={dataKey} name={name} stroke={color} strokeWidth={2}
      dot={{ r: 3, strokeWidth: 2, stroke: color, fill: color }} activeDot={{ r: 6 }}
      isAnimationActive={false} />
  );
}

/** Column chooser. Rendered through a portal with fixed positioning: an
 *  absolutely positioned panel is clipped by the nearest scrolling ancestor,
 *  and this page scrolls. */
function ColumnsMenu({ columns, hidden, onToggle, onReset, onMove }: {
  columns: Column[];
  hidden: Set<string>;
  onToggle: (key: string) => void;
  onReset: () => void;
  onMove: (from: string, to: string) => void;
}) { return <ColumnVisibilityMenu menu="missed-calls" columns={columns.map(column => ({ ...column, locked: column.key === "date" }))} isVisible={key => !hidden.has(key)} onToggle={onToggle} onReset={onReset} onReorder={onMove} />; }

/* Without this, anything that throws while rendering takes the subtree with it
 * and the tab shows an empty panel — no message, nothing in the UI to act on.
 * A visible failure is worth far more than a silent one. */
class MissedCallsBoundary extends Component<
  { children: ReactNode; embedded: boolean },
  { message: string | null }
> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[MissedCalls] render failed", error, info.componentStack);
  }

  render() {
    if (this.state.message === null) return this.props.children;
    return (
      <div className={`flex items-center justify-center p-8 ${this.props.embedded ? "min-h-[320px]" : "h-full bg-dark-bg"}`}>
        <div className="max-w-md rounded-2xl border border-dark-border bg-dark-bg2 p-6 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-red-500/30 bg-red-500/10 text-red-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <p className="text-[13px] font-semibold text-dark-text2">Missed Calls could not be displayed</p>
          <p className="mt-1 text-[11px] leading-relaxed text-dark-text3">{this.state.message}</p>
          <button
            onClick={() => {
              // Most likely a cached copy in a shape this build cannot read.
              try { sessionStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
              memoryCache = null;
              this.setState({ message: null });
            }}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400 transition-colors hover:bg-indigo-500/25"
          >
            <RefreshCw size={12} /> Clear and retry
          </button>
        </div>
      </div>
    );
  }
}

export default function MissedCallsPage(props: Props) {
  return (
    <MissedCallsBoundary embedded={Boolean(props.embedded)}>
      <MissedCallsView {...props} />
    </MissedCallsBoundary>
  );
}

function MissedCallsView({ embedded = false, onLastUpdatedChange, dateFrom, dateTo, refreshSignal = 0 }: Props) {
  /* Seeded from the cache in the initial state, not in an effect: an effect
     would paint one empty frame first, which is the flash this is meant to
     remove. */
  const [data, setData] = useState<Payload | null>(readCache);
  const [loading, setLoading] = useState(() => readCache() === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [volumeMode, setVolumeMode] = useState<ChartMode>("area");
  const [rateMode, setRateMode] = useState<ChartMode>("line");
  const palette = useChartPalette();

  /* Held in a ref, not read straight from props inside `load`.
     The host passes an inline arrow, so the prop is a new function on every
     render. Putting it in `load`'s dependency list would rebuild `load` each
     render, which would re-fire the effect below that calls it — a fetch loop
     that never settles. */
  const lastUpdatedRef = useRef(onLastUpdatedChange);
  useEffect(() => { lastUpdatedRef.current = onLastUpdatedChange; });

  // ── filters ──
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(new Set());
  /* The reader's chosen column order, as keys. Empty means "whatever order the
     sheet has" — the sheet stays in charge until someone overrides it. */
  const [colOrder, setColOrder] = useState<string[]>([]);
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "date", dir: "asc" });

  const load = useCallback(async (refresh = false) => {
    // Only show the spinner when there is nothing on screen to keep. A revalidate
    // behind a cached copy must not blank the page out.
    if (refresh) setRefreshing(true);
    else if (readCache() === null) setLoading(true);
    setError(null);
    try {
      const raw = (await api.getMissedCalls(refresh)) as Partial<Payload>;
      const res = normalise(raw);
      if (!res) throw new Error("The server sent no call data.");
      setData(res);
      writeCache(res);
      setError(null);
      lastUpdatedRef.current?.(res.fetched_at ? new Date(res.fetched_at) : null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      lastUpdatedRef.current?.(null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // The host's Refresh button, driving this view — see `refreshSignal`.
  useEffect(() => {
    if (refreshSignal > 0) void load(true);
  }, [refreshSignal, load]);

  /* Prefer the sheet's own column list; fall back to the known shape when the
     backend does not send one, so the page never renders blank. Any fallback
     column with no data in it is dropped rather than shown as a column of
     dashes. */
  const sheetColumns = useMemo<Column[]>(() => {
    if (data?.columns?.length) return data.columns;
    const rows = data?.daily ?? [];
    if (!rows.length) return [];
    return FALLBACK_COLUMNS.filter(
      c => c.key === "date" || rows.some(r => r[c.key] !== undefined && r[c.key] !== "")
    );
  }, [data]);

  /* The sheet decides which columns exist; the reader decides their order.
     Anything reordered keeps its place, anything new in the sheet is appended
     rather than silently dropped, and a column removed from the sheet
     disappears — so the two stay in sync without either overwriting the other. */
  const columns = useMemo<Column[]>(() => {
    if (!colOrder.length) return sheetColumns;
    const byKey = new Map(sheetColumns.map(c => [c.key, c]));
    const ordered = colOrder.map(k => byKey.get(k)).filter((c): c is Column => Boolean(c));
    const seen = new Set(ordered.map(c => c.key));
    return [...ordered, ...sheetColumns.filter(c => !seen.has(c.key))];
  }, [sheetColumns, colOrder]);

  const moveColumn = useCallback((from: string, to: string) => {
    if (from === to) return;
    setColOrder(prev => {
      const base = prev.length ? prev : columns.map(c => c.key);
      const next = base.filter(k => k !== from);
      const at = next.indexOf(to);
      if (at === -1) return prev;
      next.splice(at, 0, from);
      return next;
    });
  }, [columns]);

  const allDays = useMemo(() => (data?.daily ?? []).map(d => d.date), [data]);

  /* A new export replaces the week, so a day picked from the old one no longer
     exists and the filter would match nothing — the page would come back empty
     after a refresh with no hint why. Drop any selection the new data cannot
     satisfy, and do the same for a sort on a column that has gone. */
  useEffect(() => {
    if (!allDays.length) return;
    setFromDay(d => (d && !allDays.includes(d) ? "" : d));
    setToDay(d => (d && !allDays.includes(d) ? "" : d));
  }, [allDays]);

  useEffect(() => {
    if (!columns.length) return;
    setSort(s => (columns.some(c => c.key === s.key) ? s : { key: "date", dir: "asc" }));
  }, [columns]);

  /* Rows after the day filter. Everything on the Analysis tab is derived from
     this one list, so the tiles, the charts and the table can never disagree. */
  /* One day filter, whichever context this is in: the host's range when there is
     a host, this view's own dropdowns when it is standing alone. */
  const hostRange = Boolean(dateFrom || dateTo);
  const rangeFrom = hostRange ? (dateFrom ?? "") : fromDay;
  const rangeTo = hostRange ? (dateTo ?? "") : toDay;

  const rows = useMemo(() => {
    let out = data?.daily ?? [];
    if (rangeFrom) out = out.filter(r => r.date >= rangeFrom);
    if (rangeTo) out = out.filter(r => r.date <= rangeTo);
    return out;
  }, [data, rangeFrom, rangeTo]);

  const filtered = rows.length !== (data?.daily.length ?? 0);

  const sortedRows = useMemo(() => {
    const out = [...rows];
    const { key, dir } = sort;
    out.sort((a, b) => {
      const av = a[key], bv = b[key];
      let cmp: number;
      if (typeof av === "number" && typeof bv === "number") cmp = av - bv;
      else cmp = String(av ?? "").localeCompare(String(bv ?? ""));
      return dir === "asc" ? cmp : -cmp;
    });
    return out;
  }, [rows, sort]);

  /* Totals for the days on screen. When nothing is filtered out the sheet's own
     summary block wins — it is what the person who produced the export signed
     off on; the row sums are only used when a filter makes them differ. */
  const view: Totals = useMemo(() => {
    const sheet = data?.totals;
    const sum = (key: string) =>
      rows.reduce<number | null>((acc, r) => {
        const v = num(r[key]);
        return v == null ? acc : (acc ?? 0) + v;
      }, null);

    if (!filtered && sheet) return sheet;

    const inbound = sum("inbound");
    const missed = sum("missed");
    const answered = sum("answered") ?? (inbound != null && missed != null ? inbound - missed : null);
    const returned = sum("returned");
    return {
      inbound,
      outbound: sum("outbound"),
      missed,
      returned,
      answered,
      answer_rate: inbound && answered != null ? Math.round((answered / inbound) * 1000) / 10 : null,
      missed_rate: inbound && missed != null ? Math.round((missed / inbound) * 1000) / 10 : null,
      return_rate: missed && returned != null ? Math.round((returned / missed) * 1000) / 10 : null,
      return_rate_text: missed && returned != null ? `${Math.round((returned / missed) * 1000) / 10}%` : "",
      avg_return_time: sheet?.avg_return_time ?? "",
    };
  }, [data, rows, filtered]);

  /* An integrity check, not decoration: if the sheet's own total does not match
     the days listed underneath it, one of the two blocks is wrong and nobody
     should be reading the figure without knowing that. */
  const mismatch = useMemo(() => {
    if (filtered || !data?.totals.inbound) return null;
    const rowSum = (data.daily ?? []).reduce((a, r) => a + (num(r.inbound) ?? 0), 0);
    return rowSum && rowSum !== data.totals.inbound
      ? { sheet: data.totals.inbound, rows: rowSum }
      : null;
  }, [data, filtered]);

  const chartData = useMemo(
    () => rows.map(d => ({ ...d, label: dayLabel(d.date) })),
    [rows]
  );

  /* Judged from the rows themselves, never from column metadata: the metadata is
     optional and a chart must not vanish because a field was missing from it. */
  const hasSplit =
    rows.some(r => typeof r.answered === "number") && rows.some(r => typeof r.missed === "number");
  const hasRate = rows.some(r => typeof r.missed_rate === "number");

  const visibleColumns = columns.filter(c => !hiddenCols.has(c.key));
  const clearFilters = () => { setFromDay(""); setToDay(""); };

  const toggleCol = (key: string) =>
    setHiddenCols(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
        // Sorting by a column you have just hidden reorders the table with no
        // visible cause. Hand the sort back to the date column instead.
        setSort(s => (s.key === key ? { key: "date", dir: "asc" } : s));
      }
      return next;
    });

  const toggleSort = (key: string) =>
    setSort(s => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));

  /* 11px to match the table's own text, so the chart labels and the numbers
     underneath them read as one size, not two. */
  const axis = {
    stroke: "currentColor",
    fontSize: 11,
    tickLine: false,
    axisLine: false,
    tickMargin: 8,
  };

  /* Only the words this view puts on screen. The sheet defines more metrics than
     the page shows, and listing all of them buried the two that matter. The
     sheet's own wording wins where it has one; the short fallback covers a sheet
     that defines nothing. */
  const definitions = useMemo(() => {
    const fromSheet = (name: string) =>
      data?.summary.find(m => m.metric.toLowerCase() === name.toLowerCase())?.definition ?? "";
    const wanted: { term: string; tone: keyof typeof PILL_TONES; sheetKey: string; fallback: string }[] = [
      { term: "Answered", tone: "emerald", sheetKey: "",
        fallback: "Calls received, less the ones missed." },
      { term: "Missed", tone: "red", sheetKey: "Missed inbound calls",
        fallback: "An incoming call sent to voicemail or left unanswered." },
      { term: "Called back", tone: "slate", sheetKey: "Returned missed calls",
        fallback: "A later outbound call to the number that was missed." },
    ];
    return wanted
      .map(w => ({ term: w.term, tone: w.tone, text: (w.sheetKey && fromSheet(w.sheetKey)) || w.fallback }))
      .filter(d => d.text);
  }, [data]);

  /* ── END OF HOOKS ────────────────────────────────────────────
   * Every hook must be declared above this line.
   *
   * The early returns below make the rest of this function conditional, so a
   * hook placed after them runs on some renders and not others. React counts
   * hooks per render and throws #310 ("rendered more hooks than during the
   * previous render") the moment that count changes — which is what crashed
   * this tab into its error boundary as soon as `loading` flipped to false.
   *
   * It reached production because the project has no ESLint, so
   * `react-hooks/rules-of-hooks` never ran. `tsc` and `vite build` cannot see
   * this class of bug; both stayed green throughout.
   */

  const shellClass = embedded
    ? "space-y-5"
    : "h-full space-y-5 overflow-y-auto bg-dark-bg px-6 py-6 pb-24";
  const stateClass = embedded ? "min-h-[320px]" : "h-full bg-dark-bg";

  const frame = (children: ReactNode) => (
    <PageLoadingBoundary scope={embedded ? "local" : "page"} skeletonKey="missed_calls" name="Missed Calls" contentOnly={embedded} columns={visibleColumns.map(column => ({ key: column.key, label: column.label, width: column.type === "date" ? 190 : 120, kind: column.type === "date" ? "text" : "number" }))} loading={loading && !data} error={Boolean(error)}>
      {children}
    </PageLoadingBoundary>
  );

  // Only take over the whole panel when there is nothing to show. With a cached
  // copy on screen, a failed revalidate is a banner, not a blank page.
  if (!data) {
    return frame(
      <div className={`flex items-center justify-center p-8 ${stateClass}`}>
        <div className="max-w-md rounded-2xl border border-dark-border bg-dark-bg2 p-6 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-red-500/30 bg-red-500/10 text-red-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <p className="text-[13px] font-semibold text-dark-text2">Could not load the call review</p>
          <p className="mt-1 text-[11px] leading-relaxed text-dark-text3">{error}</p>
          <button
            onClick={() => load(true)}
            disabled={loading || refreshing}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400 transition-colors hover:bg-indigo-500/25"
          >
            <RefreshCw size={12} /> Try again
          </button>
        </div>
      </div>
    );
  }

  const returnedIsAlarming =
    view.returned != null && view.missed != null && view.missed > 0 && (view.return_rate ?? 0) < 25;

  return frame(
    <div className={shellClass}>

      {/* ── Header ──
          Title, coverage and every control on one line. The filters used to sit
          in a panel of their own below this, which cost a full row of height on
          a tab that is mostly chart and table — the things worth looking at. */}
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          {!embedded && (
            <PanelTitle className="truncate text-xl font-bold leading-tight text-dark-text">Missed Calls</PanelTitle>
          )}
          <p className={`truncate text-[11px] text-dark-text3 ${embedded ? "" : "mt-0.5"}`}>
            {data.coverage.text || "Coverage not stated"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {allDays.length > 0 && !hostRange && (<>
            <label className="flex items-center gap-1.5 text-[11px] text-dark-text3">
              <CalendarRange size={12} />
              <select
                value={fromDay}
                onChange={e => setFromDay(e.target.value)}
                aria-label="First day shown"
                className="rounded-lg border border-dark-border2 bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2"
              >
                <option value="">First day</option>
                {/* Each end limited by the other, so an impossible range cannot
                    be built in the first place. */}
                {allDays.filter(d => !toDay || d <= toDay).map(d => (
                  <option key={d} value={d}>{fullDate(d)}</option>
                ))}
              </select>
              <span>to</span>
              <select
                value={toDay}
                onChange={e => setToDay(e.target.value)}
                aria-label="Last day shown"
                className="rounded-lg border border-dark-border2 bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2"
              >
                <option value="">Last day</option>
                {allDays.filter(d => !fromDay || d >= fromDay).map(d => (
                  <option key={d} value={d}>{fullDate(d)}</option>
                ))}
              </select>
            </label>

            {/* Keyed on a dropdown having a value, not on rows being dropped:
                picking "from the first day" filters nothing out, but leaving a
                set dropdown with no way to reset it is still wrong. */}
            {(fromDay || toDay) && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-dark-border2 bg-dark-bg3 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text2 transition-colors hover:text-dark-text"
              >
                <X size={11} /> Clear
              </button>
            )}
          </>)}

          {allDays.length > 0 && (
            <ColumnsMenu
              columns={columns}
              hidden={hiddenCols}
              onToggle={toggleCol}
              onMove={moveColumn}
              onReset={() => { setHiddenCols(new Set()); setColOrder([]); }}
            />
          )}

          {/* Embedded, the host's Refresh button drives this view through
              `refreshSignal` — a second Refresh on the same screen would leave
              the reader guessing which one applies. Standalone there is no host
              button, so the view keeps its own. */}
          {embedded
            ? refreshing && (
                <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3">
                  <RefreshCw size={12} /> Refreshing…
                </span>
              )
            : (
              <button aria-busy={Boolean(refreshing)}
                onClick={() => load(true)}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400 transition-colors hover:bg-indigo-500/25 disabled:opacity-50"
              >
                <RefreshCw size={12} />
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
            )}
        </div>
      </header>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
          <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-400" />
          <p className="text-[11px] leading-relaxed text-dark-text2">
            Could not reach the sheet just now, so these are the figures from the last successful
            read. Press Refresh to try again.
          </p>
        </div>
      )}

      {data.stale && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] font-semibold text-amber-400">
          Showing the last copy that loaded — the sheet could not be reached just now.
        </div>
      )}

      {mismatch && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
          <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-400" />
          <p className="text-[11px] leading-relaxed text-dark-text2">
            The sheet's own total says <span className="font-bold">{fmt(mismatch.sheet)}</span> calls received,
            but the daily rows add up to <span className="font-bold">{fmt(mismatch.rows)}</span>. The summary block
            and the daily table in the sheet do not agree — worth checking before using either figure.
          </p>
        </div>
      )}



      {filtered && (
        <div className="flex items-start gap-2.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2.5">
          <Info size={13} className="mt-0.5 shrink-0 text-indigo-400" />
          <p className="text-[11px] leading-relaxed text-dark-text2">
            Every number below — the tiles, the charts and the table — is for the{" "}
            <span className="font-bold">{rows.length} selected day{rows.length === 1 ? "" : "s"}</span>, not the whole week.
          </p>
        </div>
      )}

      {rows.length === 0 ? (
        <div className={`${PANEL} p-10 text-center`}>
          <p className="text-[13px] font-semibold text-dark-text2">No days to show</p>
          <p className="mt-1 text-[11px] leading-relaxed text-dark-text3">
            {allDays.length === 0
              ? "This sheet has no rows under “Daily activity”."
              : hostRange
                ? `This sheet covers ${data.coverage.text || "a different week"}, which is outside the date range set at the top of the page. Widen that range to see it.`
                : "No day falls inside the range you picked."}
          </p>
          {allDays.length > 0 && !hostRange && (
            <button
              type="button"
              onClick={clearFilters}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400"
            >
              <X size={12} /> Clear the filter
            </button>
          )}
        </div>
      ) : (<>

        {/* ── Headline numbers ── */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-5">
          <StatTile
            tone="indigo" icon={PhoneIncoming} label="Calls received"
            value={fmt(view.inbound)}
            caption={`${fmt(view.outbound)} outgoing over the same days`}
          />
          <StatTile
            tone="emerald" icon={PhoneIncoming} label="Answered"
            value={fmt(view.answered)}
            caption={view.answer_rate != null ? `${view.answer_rate}% of calls received` : "Picked up"}
          />
          <StatTile
            tone="red" icon={PhoneMissed} label="Missed"
            value={fmt(view.missed)}
            caption={view.missed_rate != null ? `${view.missed_rate}% of calls received` : "Voicemail or unanswered"}
          />
          <StatTile
            tone={returnedIsAlarming ? "red" : "emerald"} icon={PhoneForwarded} label="Called back"
            value={fmt(view.returned)}
            caption={view.return_rate_text ? `${view.return_rate_text} of missed calls` : "Missed calls returned"}
          />
          {/* The sheet gives one average for the whole export and there is no way
              to recompute it per day, so under a filter it is labelled as the
              week's figure rather than quietly implying it moved with the rest. */}
          <StatTile
            tone="indigo" icon={Clock} label="Avg. return time"
            value={tidyDuration(view.avg_return_time) || "—"}
            caption={
              !view.avg_return_time ? "Not stated in the sheet"
              : filtered ? "Across the whole week"
              : "From missed call to call back"
            }
          />
        </div>

        {/* ── Charts ── */}
        {(hasSplit || hasRate) && (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">

            {hasSplit && (
              <ChartCard title="Answered and missed" tone="emerald" mode={volumeMode} onMode={setVolumeMode}>
                <div className="h-[300px] w-full text-dark-text3">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: -6, bottom: 0 }} barCategoryGap="22%">
                      <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.1} strokeDasharray="3 3" />
                      <XAxis dataKey="label" {...axis} />
                      <YAxis {...axis} width={40} />
                      <Tooltip cursor={{ fill: "currentColor", fillOpacity: 0.06 }} content=<ChartTooltip /> />
                      <Legend verticalAlign="top" align="right" height={28} iconType="circle" iconSize={8}
                        wrapperStyle={{ fontSize: 11, fontWeight: 600, color: "currentColor", paddingBottom: 4 }} />
                      {series({ mode: volumeMode, dataKey: "answered", name: "Answered", color: palette.answered, stackId: "calls" })}
                      {series({ mode: volumeMode, dataKey: "missed", name: "Missed", color: palette.missed, stackId: "calls", radius: [4, 4, 0, 0] })}
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </ChartCard>
            )}

            {/* Its own chart, never a second axis on the one beside it: a count
                and a percentage cannot share a y-scale. */}
            {hasRate && (
              <ChartCard title="Share of calls missed" tone="red" mode={rateMode} onMode={setRateMode}>
                <div className="h-[300px] w-full text-dark-text3">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: -4, bottom: 0 }} barCategoryGap="30%">
                      <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.1} strokeDasharray="3 3" />
                      <XAxis dataKey="label" {...axis} />
                      <YAxis {...axis} width={48} unit="%" domain={[0, 100]} />
                      <Tooltip cursor={{ stroke: "currentColor", strokeOpacity: 0.25 }} content=<ChartTooltip suffix="%" /> />
                      {series({ mode: rateMode, dataKey: "missed_rate", name: "Missed", color: palette.rate, radius: [4, 4, 0, 0] })}
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </ChartCard>
            )}
          </div>
        )}

        {/* ── Day by day ──
            Columns come from the sheet, so this shows whatever the sheet holds.
            Also the accessible fallback for readers the chart colours do not
            serve, which is why it is always on screen. */}
        <PC.Provider panelKey={embedded ? "customer_service.missed_calls" : "missed_calls"}>
        <div className={`${PANEL} overflow-hidden`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dark-border px-4 py-3">
            <SectionPill icon={Table2} tone="slate">Day by day</SectionPill>
            <PC.Toolbar />
            <span className="text-[11px] tabular-nums text-dark-text3">
              {rows.length} row{rows.length === 1 ? "" : "s"} · {visibleColumns.length} column{visibleColumns.length === 1 ? "" : "s"}
            </span>
          </div>
          <div className="overflow-x-auto">
            {/* Same sheet conventions as the Products dashboard: fixed layout,
                separated borders, 12px text, rectangular pill headings and a
                rule between every column. */}
            <ColorableTable id="MissedCallsPage-1"><table className="w-full min-w-[760px] table-fixed border-separate border-spacing-0 text-xs">
              <colgroup>
                {visibleColumns.map(c => (
                  <col key={c.key} style={c.type === "date" ? { width: "190px" } : undefined} />
                ))}
                <PC.Cols />
              </colgroup>
              <thead>
                <tr className="sticky top-0 z-10">
                  <PC.Headers>
                  {visibleColumns.map(c => {
                    const active = sort.key === c.key;
                    return (
                      <th
                        key={c.key}
                        onClick={() => toggleSort(c.key)}
                        tabIndex={0}
                        onKeyDown={e => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            toggleSort(c.key);
                          }
                        }}
                        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
                        title={c.derived ? `${c.label} is worked out here, not a column in the sheet` : undefined}
                        className="group cursor-pointer select-none border-b-2 border-r border-b-dark-border border-r-dark-border/30 bg-dark-bg2 px-2 py-2.5 text-center align-middle outline-none last:border-r-0 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-indigo-500/50"
                      >
                        <ColumnPill
                          label={c.label}
                          tone={active ? "indigo" : COLUMN_TONES[c.key] ?? "slate"}
                          derived={c.derived}
                        >
                          {active
                            ? (sort.dir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />)
                            : <ArrowDown size={10} className="opacity-0 transition-opacity group-hover:opacity-50" />}
                        </ColumnPill>
                      </th>
                    );
                  })}
                  </PC.Headers>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map(row => (
                  <tr key={row.date} className="transition-colors hover:bg-dark-bg3/50 h-10">
                    <PC.Cells rowId={row.date}>
                    {visibleColumns.map(c => {
                      const v = row[c.key];
                      const cell = "border-b border-r border-dark-border/30 px-3 py-3.5 text-center align-middle last:border-r-0";
                      if (c.type === "date") {
                        return (
                          <td key={c.key} className={`${cell} whitespace-nowrap font-semibold text-dark-text`}>
                            {rowDate(row.date)}
                          </td>
                        );
                      }
                      const tone =
                        c.key === "answered" ? "text-emerald-400"
                        : c.key === "missed" || c.key === "missed_rate" ? "text-red-400"
                        : "text-dark-text2";
                      return (
                        <td key={c.key} className={`${cell} tabular-nums ${tone}`}>
                          {v == null || v === "" ? "—" : c.type === "percent" ? `${v}%` : String(v)}
                        </td>
                      );
                    })}
                    </PC.Cells>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-dark-bg3 h-10">
                  {visibleColumns.map(c => {
                    const cell = "border-t-2 border-r border-t-dark-border border-r-dark-border/30 px-3 py-3 text-center align-middle font-bold last:border-r-0";
                    if (c.type === "date") {
                      return (
                        <td key={c.key} className={`${cell} whitespace-nowrap`}>
                          <ColumnPill label={`Total · ${rows.length} day${rows.length === 1 ? "" : "s"}`} tone="slate" />
                        </td>
                      );
                    }
                    if (c.type === "percent") {
                      // A percentage cannot be summed. Only the one rate the page
                      // knows how to recompute over a range is shown.
                      const pct = c.key === "missed_rate" ? view.missed_rate : null;
                      return (
                        <td key={c.key} className={`${cell} tabular-nums text-red-400`}>
                          {pct == null ? "—" : `${pct}%`}
                        </td>
                      );
                    }
                    const total = rows.reduce<number | null>((acc, r) => {
                      const v = num(r[c.key]);
                      return v == null ? acc : (acc ?? 0) + v;
                    }, null);
                    const tone =
                      c.key === "answered" ? "text-emerald-400"
                      : c.key === "missed" ? "text-red-400"
                      : "text-dark-text";
                    return <td key={c.key} className={`${cell} tabular-nums ${tone}`}>{fmt(total)}</td>;
                  })}
                  <PC.Spacer />
                </tr>
              </tfoot>
            </table></ColorableTable>
          </div>
        </div>
        </PC.Provider>

      </>)}

      {/* ── What the words mean ──
          Source details live on the Customer Service Connection tab; only the
          definitions stay here, because a reader looking at "missed" needs to
          know what it counts without leaving the page.

          Narrowed to the words actually on screen. The sheet also defines
          metrics this view never shows, and printing those made the section a
          wall of text that people skipped — taking the two definitions that
          matter with it. Nothing on screen to define, no section. */}
      {definitions.length > 0 && (
        <div className={`${PANEL} p-5`}>
          <div className="mb-4">
            <SectionPill icon={BookOpen} tone="slate">What these words mean</SectionPill>
          </div>
          {/* One card per term, each carrying the same coloured pill the term
              wears in the table and the charts — so "Missed" is the same red
              here as it is everywhere else on the page. A run-on list of
              term-then-sentence gave the eye nothing to land on. */}
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {definitions.map(d => (
              <div
                key={d.term}
                className="rounded-xl border border-dark-border bg-dark-bg3 p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]"
              >
                <dt className="mb-2">
                  <ColumnPill label={d.term} tone={d.tone} />
                </dt>
                <dd className="text-[11px] leading-relaxed text-dark-text3">{d.text}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
