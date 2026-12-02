import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Daily = { date: string; costs: { currency: string; total: string }[] };
const dateLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dollars = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);

export default function AIUsageTrend({ daily }: { daily: Daily[] }) {
  const points = [...daily].sort((a,b)=>a.date.localeCompare(b.date)).map(day => {
    const usd = day.costs.find(cost => cost.currency === "USD");
    return { date: day.date, value: usd ? Number(usd.total) : null };
  });
  if (!points.some(point => point.value !== null)) return <div className="ai-empty">No reported USD usage in this period.</div>;
  return <div className="ai-trend">
    <div className="ai-trend-legend"><span><i/>Usage value (USD)</span></div>
    <div style={{ height: 250, minWidth: 0 }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 18, right: 16, bottom: 6, left: 0 }}>
          <CartesianGrid stroke="rgb(var(--border))" strokeDasharray="4 4" vertical={false}/>
          <XAxis dataKey="date" tickFormatter={dateLabel} minTickGap={38} tick={{ fontSize: 10, fill: "rgb(var(--text3))" }} axisLine={false} tickLine={false}/>
          <YAxis tickFormatter={value=>`$${value}`} width={55} tick={{ fontSize: 10, fill: "rgb(var(--text3))" }} axisLine={false} tickLine={false}/>
          <Tooltip labelFormatter={label=>dateLabel(String(label))} formatter={value=>[dollars(Number(value)), "Usage value"]} contentStyle={{ background: "rgb(var(--card))", border: "1px solid rgb(var(--border))", borderRadius: 8, fontSize: 11 }}/>
          <Line type="monotone" dataKey="value" stroke="#6c63ff" strokeWidth={2.5} connectNulls={false} isAnimationActive={false} dot={points.length===1?{ r: 4 }:false} activeDot={{ r: 5 }}/>
        </LineChart>
      </ResponsiveContainer>
    </div>
    <p className="ai-footnote">Hover over a date for exact values.</p>
  </div>;
}
