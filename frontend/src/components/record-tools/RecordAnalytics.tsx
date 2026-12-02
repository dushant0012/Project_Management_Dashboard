import { useState } from "react";
import { ResponsiveContainer, AreaChart, Area, BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, LabelList } from "recharts";
import { chartData, type RecordToolContext, type ToolConfig } from "./model";
const colors = ["#635bff", "#10b981", "#f59e0b", "#ec4899", "#0ea5e9", "#8b5cf6"];
export default function RecordAnalytics({ context, config }: { context: RecordToolContext; config: ToolConfig }) {
  const [chart, setChart] = useState(config.chart);
  const [values, setValues] = useState(false);
  const result = chartData(context, { ...config, chart });
  const metric = config.metric === "count" ? "Record count" : context.fields.find(field => field.key === config.metric)?.label || config.metric;
  const chartProps = { data: result.points, margin: { top: 24, right: 24, bottom: 24, left: 8 } };
  const axes = <><CartesianGrid strokeDasharray="3 5" opacity={0.3} /><XAxis dataKey="name" tick={{ fontSize: 11 }} minTickGap={30} /><YAxis tick={{ fontSize: 11 }} /><Tooltip formatter={value => [Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 }), metric]} /><Legend /></>;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex gap-1 rounded-lg border border-dark-border bg-dark-bg3 p-1" aria-label="Chart type">{(["line", "bar", "pie"] as const).map(kind => <button key={kind} type="button" aria-pressed={chart === kind} onClick={() => setChart(kind)} className={`rounded-md px-3 py-1.5 text-xs capitalize ${chart === kind ? "bg-indigo-600 text-white" : "text-dark-text2"}`}>{kind}</button>)}</div><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={values} onChange={event => setValues(event.target.checked)} />Show values</label></div>
    <p className="text-xs text-dark-text3">{context.scope === "page" ? "Current filtered records" : `Current order #${context.order}`} · {context.rows.length} source records · {config.metric === "count" ? "Count" : "Sum"}: {metric}</p>
    {result.error || !result.points.length || (chart === "pie" && !result.points.some(point => point.value > 0)) ? <p role="status" className="rounded-xl border border-dashed border-dark-border p-8 text-center text-sm text-dark-text3">{result.error || "No numeric data available for this selection."}</p> : <div className="h-80 min-w-0 rounded-xl border border-dark-border bg-gradient-to-b from-indigo-500/[0.03] to-transparent p-3">
      <ResponsiveContainer width="100%" height="100%">
        {chart === "line" ? <AreaChart {...chartProps}>{axes}<Area type="linear" dataKey="value" name={metric} stroke={colors[0]} strokeWidth={2.5} fill={colors[0]} fillOpacity={0.1} dot={{ r: 3 }} activeDot={{ r: 6 }}>{values && <LabelList dataKey="value" position="top" fontSize={10} />}</Area></AreaChart>
          : chart === "bar" ? <BarChart {...chartProps}>{axes}<Bar dataKey="value" name={metric} fill={colors[0]} radius={[6, 6, 0, 0]} maxBarSize={60}>{values && <LabelList dataKey="value" position="top" fontSize={10} />}</Bar></BarChart>
          : <PieChart><Pie data={result.points} dataKey="value" nameKey="name" innerRadius="45%" outerRadius="75%" paddingAngle={2} label={values ? entry => `${entry.name}: ${entry.value}` : false}>{result.points.map((point, index) => <Cell key={point.name} fill={colors[index % colors.length]} />)}</Pie><Tooltip formatter={value => Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })} /><Legend /></PieChart>}
      </ResponsiveContainer>
    </div>}
    {result.omitted > 0 && <p className="text-xs text-dark-text3">{result.omitted} records omitted because the selected value or date is missing.</p>}
  </div>;
}
