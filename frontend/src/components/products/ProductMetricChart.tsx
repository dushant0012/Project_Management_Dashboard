import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Point = { date?: string; pageviews?: number; sold?: number; returns?: number };

function dayLabel(value: string) {
  const date = new Date(`${value}T00:00:00`);
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const tooltipStyle = { background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 10 };
const labelStyle = { color: "rgb(var(--text2))", fontSize: 10 };

/** Loaded only after a product chart is opened, so the products table does not wait on the chart library. */
export default function ProductMetricChart({ graphType, graphData }: { graphType: string; graphData: Point[] }) {
  if (graphType === "views" || graphType === "sold") {
    return (
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={graphData}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" vertical={false} />
          <XAxis dataKey="date" tick={{ fontSize: 9, fill: "#6b7280" }} tickLine={false} tickFormatter={dayLabel} />
          <YAxis tick={{ fontSize: 9, fill: "#6b7280" }} tickLine={false} axisLine={false} width={42} />
          <Tooltip contentStyle={tooltipStyle} labelStyle={labelStyle} />
          <Bar
            dataKey={graphType === "views" ? "pageviews" : "sold"}
            fill={graphType === "views" ? "#6366f1" : "#10b981"}
            radius={[4, 4, 0, 0]}
            minPointSize={3}
            name={graphType === "views" ? "Pageviews" : "Units Sold"}
          />
        </BarChart>
      </ResponsiveContainer>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={graphData}>
        <defs>
          <linearGradient id="pvGradPopup" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.35} />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" vertical={false} />
        <XAxis dataKey="date" tick={{ fontSize: 9, fill: "#6b7280" }} tickLine={false} tickFormatter={dayLabel} />
        <YAxis tick={{ fontSize: 9, fill: "#6b7280" }} tickLine={false} axisLine={false} width={35} />
        <Tooltip contentStyle={tooltipStyle} labelStyle={labelStyle} />
        <Area type="monotone" dataKey="returns" stroke="#f59e0b" fill="url(#pvGradPopup)" strokeWidth={2} name="Returns" dot={{ r: 2 }} activeDot={{ r: 4 }} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
