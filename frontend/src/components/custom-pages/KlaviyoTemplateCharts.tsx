import { useEffect, useRef, useState } from "react";
import { Pencil, RotateCcw, ZoomIn } from "lucide-react";
import { Bar, Brush, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../../lib/api";

export type ChartSpec = { title: string; x: string; y: string[] };
type ChartResult = ChartSpec & { missing: string[]; points: Array<{ x: string; y0?: number; y1?: number }> };
type Props = {
  pageId: string;
  query: { source_id?: string; search?: string; filters?: Record<string, string>; date_from?: string; date_to?: string };
  refreshKey: unknown;
  specs?: ChartSpec[];
  onSpecsChange: (specs: ChartSpec[]) => void;
};

export const DEFAULT_KLAVIYO_CHARTS: ChartSpec[] = [
  { title: "Revenue & Delivered", x: "Sent Date", y: ["Revenue", "Delivered"] },
  { title: "Open & Click Rate", x: "Sent Date", y: ["Open Rate", "Click Rate"] },
];
const COLORS = ["#10b981", "#6366f1"];
const axis = { fontSize: 9, fill: "rgb(var(--chart-axis))" };
const tooltipStyle = { background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 10 };

function EditableTitle({ value, onSave }: { value: string; onSave: (next: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => { const next = (draft ?? "").trim(); if (next && next !== value) onSave(next); setDraft(null); };
  if (draft !== null) return <input autoFocus value={draft} maxLength={80} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === "Enter") commit(); if (event.key === "Escape") setDraft(null); }} className="input-field h-7 w-full max-w-xs px-2 text-xs font-semibold" aria-label="Chart title" />;
  return <button type="button" onClick={() => setDraft(value)} className="group inline-flex items-center gap-1.5 text-left text-xs font-semibold text-dark-text" title="Rename chart">{value}<Pencil size={11} className="text-dark-text3 opacity-0 transition-opacity group-hover:opacity-100" /></button>;
}

export function KlaviyoTemplateCharts({ pageId, query, refreshKey, specs, onSpecsChange }: Props) {
  const [charts, setCharts] = useState<ChartResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState<Record<number, { startIndex?: number; endIndex?: number }>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const queryKey = JSON.stringify(query);
  const specKey = JSON.stringify((specs || []).map(spec => [spec.x, spec.y]));
  const activeSpecs = specs?.length ? specs : DEFAULT_KLAVIYO_CHARTS;

  useEffect(() => {
    const element = rootRef.current;
    if (!element || ready) return;
    let timer = 0;
    const reveal = () => { timer = window.setTimeout(() => setReady(true), 180); };
    if (typeof IntersectionObserver === "undefined") { reveal(); return () => window.clearTimeout(timer); }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      reveal();
    }, { rootMargin: "240px" });
    observer.observe(element);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setLoading(true);
    api.customPages.getCharts(pageId, JSON.parse(queryKey))
      .then(response => { if (!cancelled) setCharts(response.charts); })
      .catch(() => { if (!cancelled) setCharts([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [pageId, queryKey, ready, refreshKey, specKey]);

  const rename = (index: number, title: string) => onSpecsChange(activeSpecs.map((spec, specIndex) => specIndex === index ? { ...spec, title } : spec));
  const kpis = charts.flatMap((chart, chartIndex) => chart.y.map((name, metricIndex) => {
    const values = chart.points.map(point => Number(point[`y${metricIndex}` as "y0" | "y1"] || 0));
    const isRate = /rate|ctr|cpc|cpa|roas|frequency|freq/i.test(name);
    const value = isRate && values.length ? values.reduce((sum, item) => sum + item, 0) / values.length : values.reduce((sum, item) => sum + item, 0);
    return { key: `${chartIndex}-${name}`, name, value };
  })).filter((item, index, values) => values.findIndex(candidate => candidate.name === item.name) === index).slice(0, 4);

  return <div ref={rootRef} className="space-y-4">
    {kpis.length > 0 && <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{kpis.map(kpi => <div key={kpi.key} className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-3"><div className="truncate text-[10px] font-semibold text-dark-text3" title={kpi.name}>{kpi.name}</div><div className="mt-1 truncate text-xl font-bold tabular-nums text-dark-text">{kpi.value.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div></div>)}</div>}
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
    {activeSpecs.map((spec, index) => {
      const chart = charts[index];
      const names = spec.y.filter(Boolean);
      const chartZoom = zoom[index] || {};
      const zoomed = chartZoom.startIndex !== undefined || chartZoom.endIndex !== undefined;
      return <div key={index} className="card">
        <div className="mb-3 flex min-h-7 items-center justify-between gap-3"><EditableTitle value={spec.title || `Chart ${index + 1}`} onSave={title => rename(index, title)} /><div className="flex shrink-0 items-center gap-1 text-[9px] text-dark-text3"><ZoomIn size={12} /><span className="hidden sm:inline">Drag below to zoom</span>{zoomed && <button type="button" onClick={() => setZoom(current => ({ ...current, [index]: {} }))} className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-dark-border px-2 font-semibold text-indigo-400 hover:bg-indigo-500/10"><RotateCcw size={10} />Reset</button>}</div></div>
        {ready && chart?.points.length ? <div className="h-72"><ResponsiveContainer width="100%" height="100%" debounce={80}>
          <ComposedChart data={chart.points} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
            <XAxis dataKey="x" tick={axis} tickLine={false} />
            <YAxis yAxisId="left" tick={axis} tickLine={false} axisLine={false} domain={[0, "auto"]} />
            {names.length > 1 && <YAxis yAxisId="right" orientation="right" tick={axis} tickLine={false} axisLine={false} domain={[0, "auto"]} />}
            <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: "rgb(var(--text-secondary))" }} formatter={(value: number, name: string) => [value.toLocaleString(), name]} />
            <Legend wrapperStyle={{ fontSize: 10 }} />
            {names[0] && <Bar yAxisId="left" dataKey="y0" fill={COLORS[0]} name={names[0]} radius={[3, 3, 0, 0]} opacity={0.8} maxBarSize={40} />}
            {names[1] && <Line yAxisId="right" type="monotone" dataKey="y1" stroke={COLORS[1]} strokeWidth={2} name={names[1]} dot={false} />}
            {chart.points.length > 4 && <Brush dataKey="x" height={22} travellerWidth={8} stroke="#6366f1" fill="rgb(var(--bg3))" startIndex={chartZoom.startIndex} endIndex={chartZoom.endIndex} onChange={range => setZoom(current => ({ ...current, [index]: { startIndex: range.startIndex, endIndex: range.endIndex } }))} />}
          </ComposedChart>
        </ResponsiveContainer></div> : <div className="flex h-64 items-center justify-center px-6 text-center text-xs text-dark-text3">
          {!ready || loading ? "Preparing chart…" : chart?.missing.length ? `This tab has no column: ${chart.missing.join(", ")}` : "No rows to chart yet."}
        </div>}
      </div>;
    })}
    </div>
  </div>;
}
