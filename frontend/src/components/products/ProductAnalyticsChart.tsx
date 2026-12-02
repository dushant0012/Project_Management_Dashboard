import { useId, useMemo, useState } from "react";
import { BarChart3, ChartNoAxesCombined, ChartPie } from "lucide-react";
import { Area, Bar, CartesianGrid, Cell, ComposedChart, LabelList, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipProps } from "recharts";
import { productChartView, productPieBuckets, type ProductAnalyticsPoint, type ProductChartView } from "./productAnalyticsChartModel";

const VIEW_KEY = "tdo.products.analytics.chart";
const COLORS = ["#6366f1", "#10b981", "#f59e0b", "#ec4899", "#0ea5e9", "#8b5cf6", "#64748b"];
const compact = (value: number) => Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const dateLabel = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" });

function DailyTooltip({ active, payload, label }: TooltipProps<number, string>) {
  if (!active || !payload?.length) return null;
  return <div className="min-w-44 rounded-xl border border-dark-border bg-dark-bg2 p-3 shadow-xl" role="status">
    <p className="mb-2 text-xs font-semibold text-dark-text">{dateLabel(String(label))}</p>
    {payload.map(item => <div key={String(item.dataKey)} className="flex items-center justify-between gap-6 py-1 text-xs">
      <span className="flex items-center gap-2 text-dark-text2"><span className="h-2 w-2 rounded-full" style={{ background: item.color }} />{item.name}</span>
      <b className="tabular-nums text-dark-text">{Number(item.value ?? 0).toLocaleString()}</b>
    </div>)}
  </div>;
}

export default function ProductAnalyticsChart({ data }: { data: ProductAnalyticsPoint[] }) {
  const gradientId = useId().replace(/:/g, "");
  const [view, setView] = useState<ProductChartView>(() => {
    try { return productChartView(localStorage.getItem(VIEW_KEY)); } catch { return "line"; }
  });
  const [showValues, setShowValues] = useState(false);
  const buckets = useMemo(() => productPieBuckets(data), [data]);
  const plotted = useMemo(() => data.map((point, index) => ({ ...point,
    viewsLabel: index % Math.max(1, Math.ceil(data.length / 10)) === 0 ? point.pageviews : "",
    soldLabel: index % Math.max(1, Math.ceil(data.length / 10)) === 0 ? point.sold : "",
  })), [data]);
  const choose = (next: ProductChartView) => {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* Storage is optional. */ }
  };
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label="Analytics chart type" className="inline-flex gap-1 rounded-xl border border-dark-border bg-dark-bg3 p-1">
        {([{ id: "line", label: "Line", Icon: ChartNoAxesCombined }, { id: "bar", label: "Bar", Icon: BarChart3 }, { id: "pie", label: "Pie", Icon: ChartPie }] as const).map(({ id, label, Icon }) =>
          <button key={id} type="button" aria-pressed={view === id} onClick={() => choose(id)} className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${view === id ? "bg-indigo-600 text-white shadow-sm" : "text-dark-text2 hover:bg-dark-bg2"}`}><Icon size={14} />{label}</button>)}
      </div>
      {view !== "pie" && <label className="flex items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={showValues} onChange={event => setShowValues(event.target.checked)} />Show values</label>}
    </div>
    {view === "pie" ? <div className="grid gap-4 md:grid-cols-2">
      {([{ key: "pageviews", label: "Pageviews" }, { key: "sold", label: "Sold" }] as const).map(({ key, label }) => {
        const total = buckets.reduce((sum, bucket) => sum + bucket[key], 0);
        return <section key={key} aria-label={`${label} by date range`} className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2 p-4">
          <h4 className="text-center text-xs font-semibold text-dark-text2">{label} by date range · {total.toLocaleString()}</h4>
          {total > 0 ? <div className="h-64"><ResponsiveContainer width="100%" height="100%"><PieChart>
            <Pie data={buckets} dataKey={key} nameKey="name" innerRadius="48%" outerRadius="72%" paddingAngle={3} stroke="none">
              {buckets.map((bucket, index) => <Cell key={bucket.name} fill={COLORS[index % COLORS.length]} />)}
            </Pie><Tooltip formatter={(value: number) => value.toLocaleString()} contentStyle={{ borderRadius: 12, background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border))" }} /><Legend wrapperStyle={{ fontSize: 10 }} />
          </PieChart></ResponsiveContainer></div> : <div className="grid h-64 place-items-center text-xs text-dark-text3">No {label.toLowerCase()} in this period.</div>}
        </section>;
      })}
    </div> : <div className="rounded-xl border border-dark-border bg-gradient-to-b from-indigo-500/[0.03] to-transparent p-3 sm:p-4">
      <div className="mb-3 flex justify-between text-[11px] font-semibold"><span className="text-indigo-500">Pageviews · left scale</span><span className="text-emerald-600">Sold · right scale</span></div>
      <div className="h-72 min-w-0" aria-label={`${view === "line" ? "Line" : "Bar"} chart of pageviews and sold by date`}>
        <ResponsiveContainer width="100%" height="100%" debounce={60}>
          <ComposedChart data={plotted} margin={{ top: 20, right: 4, bottom: 4, left: 0 }} barGap={2}>
            <defs>{COLORS.slice(0, 2).map((color, index) => <linearGradient key={color} id={`${gradientId}-${index}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={0.24} /><stop offset="100%" stopColor={color} stopOpacity={0.015} /></linearGradient>)}</defs>
            {/* Recharts 2 requires chart primitives as direct children, not wrapped in a fragment. */}
            <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="rgb(var(--chart-grid))" />
            <XAxis dataKey="date" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} axisLine={false} tickLine={false} tickMargin={12} minTickGap={40} tickFormatter={dateLabel} />
            <YAxis yAxisId="views" tick={{ fontSize: 10, fill: "#6366f1" }} tickFormatter={compact} tickLine={false} axisLine={false} width={44} allowDecimals={false} />
            <YAxis yAxisId="sold" orientation="right" tick={{ fontSize: 10, fill: "#059669" }} tickFormatter={compact} tickLine={false} axisLine={false} width={38} allowDecimals={false} />
            <Tooltip content={<DailyTooltip />} cursor={{ stroke: "#94a3b8", strokeDasharray: "4 4", fill: "#6366f10a" }} />
            <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11, paddingTop: 16 }} />
            {view === "bar" ? [
              <Bar key="views" yAxisId="views" dataKey="pageviews" fill="#6366f1" name="Pageviews" maxBarSize={24} radius={[4, 4, 0, 0]}>{showValues && <LabelList dataKey="viewsLabel" position="top" fontSize={10} fill="#6366f1" />}</Bar>,
              <Bar key="sold" yAxisId="sold" dataKey="sold" fill="#10b981" name="Sold" maxBarSize={24} radius={[4, 4, 0, 0]}>{showValues && <LabelList dataKey="soldLabel" position="top" fontSize={10} fill="#059669" />}</Bar>,
            ] : [
              <Area key="views" yAxisId="views" type="monotone" dataKey="pageviews" stroke="#6366f1" strokeWidth={2.5} fill={`url(#${gradientId}-0)`} dot={data.length < 2} activeDot={{ r: 5, strokeWidth: 3, stroke: "rgb(var(--bg2))" }} name="Pageviews">{showValues && <LabelList dataKey="viewsLabel" position="top" fontSize={10} fill="#6366f1" />}</Area>,
              <Area key="sold" yAxisId="sold" type="monotone" dataKey="sold" stroke="#10b981" strokeWidth={2.5} fill={`url(#${gradientId}-1)`} dot={data.length < 2} activeDot={{ r: 5, strokeWidth: 3, stroke: "rgb(var(--bg2))" }} name="Sold">{showValues && <LabelList dataKey="soldLabel" position="top" fontSize={10} fill="#059669" />}</Area>,
            ]}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-center text-[11px] text-dark-text3">Hover over a date for exact values. “Show values” labels spaced points for readability.</p>
    </div>}
  </div>;
}
