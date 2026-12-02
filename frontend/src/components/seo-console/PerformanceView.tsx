import { useContext } from "react";
import { MarketingFiltersContext } from "../marketingFilters";
import { useEffect, useState } from "react";
import { downloadApiFile } from "../../lib/api";
import { SearchBox } from "../task_management/ui";
import { countryName } from "./countries";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDown, ArrowUp, Download, Filter, Plus, X } from "lucide-react";
import {
  Card, DataTable, ErrorNote, Loading, METRICS, Pagination, Pick, ContextBar, fmtCompact, fmtDay, fmtInt, useConsoleData,
  type Column, type MetricKey, type Row, type Totals,
} from "./shared";

interface PerfData {
  start: string; end: string; previous_start: string | null; previous_end: string | null;
  totals: Totals; previous_totals: Totals | null;
  daily: (Row & { date: string })[];
  table_counts: Record<string, number>;
  hourly?: boolean; synced_at?: string;
}

export type PerfType = "web" | "image" | "video" | "news" | "discover" | "googleNews";
type Dim = "query" | "page" | "country" | "device" | "searchAppearance";
type Op = "contains" | "notContains" | "equals" | "notEquals" | "includingRegex" | "excludingRegex";
interface DimFilter { dimension: Dim; operator: Op; expression: string }

// Console date control: four quick pills, longer ranges under "More".
const QUICK = [{ key: "24h", label: "24 hours" }, { key: "7d", label: "7 days" }, { key: "28d", label: "28 days" }, { key: "3m", label: "3 months" }];
const MORE = [{ key: "6m", label: "6 months" }, { key: "12m", label: "12 months" }, { key: "16m", label: "16 months" }];
const SEARCH_TYPES: { key: PerfType; label: string }[] = [
  { key: "web", label: "Web" }, { key: "image", label: "Image" }, { key: "video", label: "Video" }, { key: "news", label: "News" },
];
const DIM_LABEL: Record<Dim, string> = {
  query: "Query", page: "Page", country: "Country", device: "Device", searchAppearance: "Search appearance",
};
const TABLE_LABELS: Record<string, string> = {
  query: "Queries", page: "Pages", country: "Countries", device: "Devices", searchAppearance: "Search appearance", date: "Days",
};
const SINGULAR: Record<string, string> = {
  query: "Query", page: "Page", country: "Country", device: "Device", searchAppearance: "Search appearance", date: "Date",
};
const OPS: { key: Op; label: string }[] = [
  { key: "contains", label: "Contains" }, { key: "notContains", label: "Doesn't contain" },
  { key: "equals", label: "Exact" }, { key: "notEquals", label: "Not exact" },
  { key: "includingRegex", label: "Matches regex" }, { key: "excludingRegex", label: "Doesn't match regex" },
];
const BRAND = "dress outlet|thedressoutlet|tdo";
function dimLabel(dim: string, value: string) {
  if (dim === "country") return countryName(value);
  if (dim === "date") return new Date(`${value}T00:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  if (dim === "device" || dim === "searchAppearance") {
    return value.replace(/_/g, " ").toLowerCase().replace(/^\w/, c => c.toUpperCase());
  }
  return value;
}

export default function PerformanceView({ site, type: fixedType }: { site: string; type?: PerfType }) {
  const marketing = useContext(MarketingFiltersContext);
  const [range, setRange] = useState("3m");
  const [searchType, setSearchType] = useState<PerfType>("web");
  const [filters, setFilters] = useState<DimFilter[]>([]);
  const [adding, setAdding] = useState(false);
  const type = fixedType ?? searchType;
  const noQuery = type === "discover" || type === "googleNews";
  const [active, setActive] = useState<Record<MetricKey, boolean>>({ clicks: true, impressions: true, ctr: false, position: false });

  const params = new URLSearchParams({ site, type, range });
  if (marketing) { params.set("start", marketing.start); params.set("end", marketing.end); }
  if (filters.length) params.set("filters", JSON.stringify(filters));
  const { data, error, loading } = useConsoleData<PerfData>(`/seo-console/performance?${params}`);
  const metricKeys = (Object.keys(METRICS) as MetricKey[]).filter(k => !noQuery || k !== "position");
  const brandOn = filters.some(f => f.dimension === "query" && f.expression === BRAND);

  const addFilter = (f: DimFilter) =>
    setFilters(fs => [...fs.filter(x => !(x.dimension === f.dimension && x.operator === f.operator)), f]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {!fixedType && (
          <Chip label="Search type">
            <select value={searchType} onChange={e => setSearchType(e.target.value as PerfType)} className="bg-transparent font-medium text-dark-text outline-none">
              {SEARCH_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </Chip>
        )}
        {!marketing && <div className="flex overflow-hidden rounded-md border border-dark-border text-[13px]" role="group" aria-label="Date range">
          {QUICK.map(r => (
            <button key={r.key} type="button" onClick={() => setRange(r.key)} aria-pressed={range === r.key}
              className={`cursor-pointer border-r border-dark-border px-3 py-1.5 transition-colors duration-150 last:border-r-0 ${
                range === r.key ? "bg-dark-accent/10 font-medium text-dark-accent" : "text-dark-text2 hover:bg-dark-bg3"}`}>
              {r.label}
            </button>
          ))}
          <select value={MORE.some(m => m.key === range) ? range : ""} onChange={e => e.target.value && setRange(e.target.value)}
            aria-label="More date ranges"
            className={`cursor-pointer bg-transparent px-2 py-1.5 outline-none ${MORE.some(m => m.key === range) ? "bg-dark-accent/10 font-medium text-dark-accent" : "text-dark-text2"}`}>
            <option value="">More</option>
            {MORE.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </div>}
        {filters.map(f => (
          <span key={`${f.dimension}${f.operator}`} className="flex items-center gap-1.5 rounded-full border border-dark-accent/40 bg-dark-accent/10 px-3 py-1.5 text-[13px] text-dark-accent">
            <Filter size={12} />
            {DIM_LABEL[f.dimension]} {OPS.find(o => o.key === f.operator)?.label.toLowerCase()}:{" "}
            <b className="max-w-[220px] truncate">{f.expression === BRAND ? "brand terms" : dimLabel(f.dimension, f.expression)}</b>
            <button type="button" aria-label="Remove filter" onClick={() => setFilters(fs => fs.filter(x => x !== f))} className="rounded-full p-0.5 hover:bg-black/10">
              <X size={12} />
            </button>
          </span>
        ))}
        {!noQuery && (
          <button type="button" onClick={() => brandOn
            ? setFilters(fs => fs.filter(f => f.expression !== BRAND))
            : addFilter({ dimension: "query", operator: "excludingRegex", expression: BRAND })}
            className={`rounded-full border px-3 py-1.5 text-[13px] ${brandOn ? "hidden" : "border-dark-border text-dark-text2 hover:bg-dark-bg3"}`}>
            Non-brand only
          </button>
        )}
        <div className="relative">
          <button type="button" onClick={() => setAdding(a => !a)}
            className="flex items-center gap-1 rounded-full border border-dark-border px-3 py-1.5 text-[13px] font-medium text-dark-text2 hover:bg-dark-bg3">
            <Plus size={14} /> New filter
          </button>
          {adding && <FilterEditor noQuery={noQuery} onClose={() => setAdding(false)} onAdd={f => { addFilter(f); setAdding(false); }} />}
        </div>
        {(filters.length > 0 || range !== "3m" || searchType !== "web") && (
          <button type="button" onClick={() => { setFilters([]); setRange("3m"); setSearchType("web"); }}
            className="cursor-pointer text-[13px] font-medium text-dark-accent hover:underline">Reset filters</button>
        )}
      </div>
      {data && (data.hourly
        ? <ContextBar label="Last 24 hours" prevStart="" prevEnd="" syncedAt={data.synced_at} />
        : <ContextBar start={data.start} end={data.end} prevStart={data.previous_start} prevEnd={data.previous_end} syncedAt={data.synced_at} />)}

      {error && <ErrorNote message={error} />}

      <section className="overflow-hidden rounded-md border border-dark-border bg-dark-bg2">
        <div className="grid grid-cols-2 lg:grid-cols-4">
          {metricKeys.map(k => {
            const m = METRICS[k];
            const on = active[k];
            return (
              <button key={k} type="button" onClick={() => setActive(a => ({ ...a, [k]: !a[k] }))}
                className="px-5 py-4 text-left transition-colors" style={on ? { background: m.color, color: "#fff" } : undefined}>
                <div className="flex items-center gap-2 text-[13px]">
                  <span className={`h-3.5 w-3.5 rounded-sm border ${on ? "border-white bg-white/90" : "border-dark-text3"}`} />
                  <span className={on ? "" : "text-dark-text2"}>{m.label}</span>
                </div>
                <div className={`mt-2 text-[28px] font-normal tabular-nums ${on ? "" : "text-dark-text"}`}>
                  {loading && !data ? "—" : m.fmt(data?.totals[k] ?? 0)}
                </div>
                {data && <Delta cur={data.totals[k]} prev={data.previous_totals?.[k] ?? 0} invert={k === "position"} light={on} />}
              </button>
            );
          })}
        </div>
        <div className="px-4 pb-4 pt-6">
          {loading && !data ? <Loading h={280} /> : data && <TrendChart rows={data.daily} active={active} />}
        </div>
      </section>

      {data && (
        <Breakdown base={params} counts={data.table_counts}
          onPick={(dim, value) => addFilter({ dimension: dim, operator: "equals", expression: value })} />
      )}
    </div>
  );
}

function Chip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-1.5 rounded-full border border-dark-border bg-dark-bg2 px-3 py-1.5 text-[13px]">
      <span className="text-dark-text3">{label}:</span>{children}
    </label>
  );
}

function FilterEditor({ noQuery, onAdd, onClose }: { noQuery: boolean; onAdd: (f: DimFilter) => void; onClose: () => void }) {
  const dims = (Object.keys(DIM_LABEL) as Dim[]).filter(d => !noQuery || (d !== "query" && d !== "searchAppearance"));
  const [dimension, setDimension] = useState<Dim>(dims[0]);
  const [operator, setOperator] = useState<Op>("contains");
  const [expression, setExpression] = useState("");
  return (
    <form onSubmit={e => { e.preventDefault(); if (expression.trim()) onAdd({ dimension, operator, expression: expression.trim() }); }}
      className="absolute left-0 top-full z-40 mt-2 w-80 space-y-3 rounded-md border border-dark-border bg-dark-bg2 p-4 shadow-xl">
      <div className="flex gap-1 overflow-x-auto">
        {dims.map(d => (
          <button key={d} type="button" onClick={() => setDimension(d)}
            className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs ${d === dimension ? "bg-dark-accent/10 text-dark-accent" : "text-dark-text3 hover:bg-dark-bg3"}`}>
            {DIM_LABEL[d]}
          </button>
        ))}
      </div>
      <select value={operator} onChange={e => setOperator(e.target.value as Op)} className="input-field w-full text-xs">
        {OPS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
      <input autoFocus value={expression} onChange={e => setExpression(e.target.value)} className="input-field w-full text-xs"
        placeholder={dimension === "country" ? "e.g. usa" : dimension === "device" ? "MOBILE, DESKTOP or TABLET" : dimension === "page" ? "e.g. /products/" : "e.g. prom dress"} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-xs text-dark-text2 hover:bg-dark-bg3">Cancel</button>
        <button type="submit" className="rounded-md bg-dark-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-dark-accent/90">Apply</button>
      </div>
    </form>
  );
}

function Delta({ cur, prev, invert, light }: { cur: number; prev: number; invert?: boolean; light?: boolean }) {
  if (!prev) return <div className="mt-1 h-4" />;
  const pct = ((cur - prev) / prev) * 100;
  const good = invert ? pct < 0 : pct > 0;
  const tone = light ? "text-white/90" : good ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";
  const Icon = pct >= 0 ? ArrowUp : ArrowDown;
  return <div className={`mt-1 flex items-center gap-0.5 text-xs tabular-nums ${tone}`}><Icon size={12} />{Math.abs(pct).toFixed(1)}%</div>;
}

function TrendChart({ rows, active }: { rows: (Row & { date: string })[]; active: Record<MetricKey, boolean> }) {
  const keys = (Object.keys(METRICS) as MetricKey[]).filter(k => active[k]);
  if (!rows.length) return <p className="py-16 text-center text-sm text-dark-text3">No data for this period.</p>;
  return (
    <ResponsiveContainer width="100%" height={280}>
      <LineChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="rgb(var(--border))" />
        <XAxis dataKey="date" tickFormatter={fmtDay} tick={{ fontSize: 11, fill: "rgb(var(--text3))" }}
          tickLine={false} axisLine={{ stroke: "rgb(var(--border))" }} minTickGap={40} />
        {keys.map((k, i) => (
          <YAxis key={k} yAxisId={k} orientation={i % 2 ? "right" : "left"} hide={i > 1}
            reversed={k === "position"} width={44} tickLine={false} axisLine={false}
            tick={{ fontSize: 11, fill: METRICS[k].color }}
            tickFormatter={v => (k === "ctr" ? `${(v * 100).toFixed(1)}%` : k === "position" ? v : fmtCompact(v))} />
        ))}
        <Tooltip
          contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border))", borderRadius: 8, fontSize: 12 }}
          labelFormatter={(d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}
          formatter={(v: number, k: string) => [METRICS[k as MetricKey].fmt(v), METRICS[k as MetricKey].label]} />
        {keys.map(k => <Line key={k} yAxisId={k} dataKey={k} stroke={METRICS[k].color} strokeWidth={2} dot={false} isAnimationActive={false} />)}
      </LineChart>
    </ResponsiveContainer>
  );
}

// Row-level metric thresholds — the common "opportunity" cuts (e.g. position 4-20 with low CTR).
interface Thresholds { minClicks: string; minImpr: string; posMin: string; posMax: string; maxCtr: string }
const NO_THRESHOLDS: Thresholds = { minClicks: "", minImpr: "", posMin: "", posMax: "", maxCtr: "" };
const PRESETS: Record<string, Partial<Thresholds>> = {
  "Striking distance (pos 4–20)": { posMin: "4", posMax: "20", minImpr: "100" },
  "Low CTR, high impressions": { minImpr: "1000", maxCtr: "1" },
  "Zero clicks": { minImpr: "100", maxCtr: "0" },
};
const PARAM: Record<keyof Thresholds, string> = { minClicks: "min_clicks", minImpr: "min_impr", posMin: "pos_min", posMax: "pos_max", maxCtr: "max_ctr" };

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Breakdown tables are paged, searched, filtered and sorted on the server — the browser only ever holds one page. */
function Breakdown({ base, counts, onPick }: {
  base: URLSearchParams; counts: Record<string, number>; onPick: (dim: Dim, v: string) => void;
}) {
  const dims = Object.keys(counts);
  const [dim, setDim] = useState(dims[0]);
  const current = counts[dim] !== undefined ? dim : dims[0];
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: "clicks", desc: true });
  const [search, setSearch] = useState("");
  const [th, setTh] = useState<Thresholds>(NO_THRESHOLDS);
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(25);
  const q = useDebounced(search);
  const t = useDebounced(th);

  const params = new URLSearchParams(base);
  params.set("dim", current);
  params.set("sort", sort.key);
  params.set("desc", String(sort.desc));
  if (q.trim()) params.set("q", q.trim());
  (Object.keys(PARAM) as (keyof Thresholds)[]).forEach(k => { if (t[k] !== "") params.set(PARAM[k], t[k]); });
  const filtered = params.toString();
  params.set("offset", String(page * size));
  params.set("limit", String(size));
  const { data, loading } = useConsoleData<{ total: number; rows: Row[] }>(`/seo-console/performance/rows?${params}`);
  useEffect(() => { setPage(0); }, [filtered]);
  const anyTh = Object.values(th).some(Boolean);
  const preset = Object.entries(PRESETS).find(([, p]) => (Object.keys(PARAM) as (keyof Thresholds)[]).every(k => (p[k] ?? "") === th[k]))?.[0];

  const columns: Column<Row>[] = [
    {
      key: "dim", label: SINGULAR[current] ?? current, sortable: true,
      render: r => {
        const v = String(r[current]);
        return current === "page"
          ? <a href={v} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} title={v}
              className="block max-w-[50vw] truncate text-dark-text hover:underline lg:max-w-[520px]">{v.replace(/^https?:\/\/(www\.)?/, "")}</a>
          : <span className="block max-w-[50vw] truncate font-medium text-dark-text lg:max-w-[520px]" title={v}>{dimLabel(current, v)}</span>;
      },
    },
    { key: "clicks", label: "Clicks", sortable: true, width: 120, render: r => <span className="font-medium text-dark-text">{fmtInt(r.clicks)}</span> },
    { key: "impressions", label: "Impressions", sortable: true, width: 140, render: r => <span className="text-dark-text2">{fmtInt(r.impressions)}</span> },
    { key: "ctr", label: "CTR", sortable: true, width: 100, render: r => <span className="text-dark-text2">{METRICS.ctr.fmt(r.ctr)}</span> },
    { key: "position", label: "Position", sortable: true, width: 110, render: r => <span className="text-dark-text2">{r.position ? r.position.toFixed(1) : "—"}</span> },
  ];

  const field = (k: keyof Thresholds, label: string, ph: string) => (
    <label className="tm-pillbtn !h-8 !gap-1.5">
      <span>{label}</span>
      <input value={th[k]} inputMode="decimal" placeholder={ph} aria-label={label}
        onChange={e => setTh(v => ({ ...v, [k]: e.target.value.replace(/[^\d.]/g, "") }))}
        className="w-12 bg-transparent text-dark-text outline-none placeholder:text-dark-text3" />
    </label>
  );

  return (
    <Card className="overflow-hidden">
      <div className="-mx-6 flex items-center gap-1 overflow-x-auto border-b border-dark-border px-4">
        {dims.map(d => (
          <button key={d} type="button" onClick={() => { setDim(d); setSearch(""); }}
            className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-3 text-[13px] font-medium transition-colors duration-150 ${
              d === current ? "border-dark-accent text-dark-accent" : "border-transparent text-dark-text3 hover:text-dark-text"}`}>
            {TABLE_LABELS[d] ?? d}
            <span className="rounded-full bg-dark-bg3 px-1.5 text-[11px] tabular-nums text-dark-text3">{fmtCompact(counts[d])}</span>
          </button>
        ))}
      </div>

      <div className="-mx-6 flex flex-wrap items-center gap-2 border-b border-dark-border px-6 py-3">
        <SearchBox value={search} onChange={setSearch} placeholder={`Search ${(TABLE_LABELS[current] ?? current).toLowerCase()}`} />
        {field("minClicks", "Clicks ≥", "0")}
        {field("minImpr", "Impr. ≥", "0")}
        {field("posMin", "Position", "min")}
        {field("posMax", "to", "max")}
        {field("maxCtr", "CTR ≤ %", "any")}
        <Pick label="Opportunity" value={preset ?? "None"} options={["None", ...Object.keys(PRESETS)]}
          onPick={v => setTh(v === "None" ? NO_THRESHOLDS : { ...NO_THRESHOLDS, ...PRESETS[v] })} />
        {anyTh && <button type="button" onClick={() => setTh(NO_THRESHOLDS)} className="cursor-pointer text-[12.5px] font-medium text-dark-accent hover:underline">Clear</button>}
        <button type="button" className="tm-btn ghost sm ml-auto"
          onClick={() => void downloadApiFile(`/seo-console/performance/export?${filtered}`, `${current}.csv`)}>
          <Download size={14} /> Export
        </button>
      </div>

      <div className={`-mx-6 -mb-5 transition-opacity duration-150 ${loading ? "opacity-60" : ""}`}>
        <DataTable tableId={`performance-${current}`} title={`Performance - ${current}`} columns={columns} rows={data?.rows ?? []} rowKey={r => String(r[current])}
          empty={loading ? "Loading…" : "No rows match these filters"}
          sort={sort} onSort={k => { setSort(s => ({ key: k, desc: s.key === k ? !s.desc : k !== "position" && k !== "dim" })); }}
          onRowClick={current === "date" ? undefined : r => onPick(current as Dim, String(r[current]))} />
        <Pagination page={page} size={size} total={data?.total ?? 0} onPage={setPage} onSize={s => { setSize(s); setPage(0); }}
          noun={(TABLE_LABELS[current] ?? current).toLowerCase()} />
      </div>
    </Card>
  );
}
