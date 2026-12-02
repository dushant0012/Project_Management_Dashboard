import {
  ResponsiveContainer, ComposedChart, Bar, Line,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  AreaChart, Area,
} from "recharts";
import { TrendingUp, ShoppingBag, Percent, Target } from "lucide-react";
import type {
  AdsOverviewData, AdsKpi, AdsSparklineKpi, AdsLocation,
} from "../../types/ads";
import AdsKpiStripExtra from "./AdsKpiStripExtra";
import AdsFunnel from "./AdsFunnel";
import AdsRevenuePlatformPanel from "./AdsRevenuePlatformPanel";

interface Props { data: AdsOverviewData }

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function fmtNumber(n: number): string { return n.toLocaleString("en-US"); }
function fmtPct(n: number): string    { return `${n.toFixed(2)}%`; }

function DeltaPill({ pct, label, invert }: { pct: number; label: string; invert?: boolean }) {
  const up = pct >= 0;
  const positive = invert ? !up : up;
  return (
    <div className="text-[10px] mt-1 flex items-center gap-1">
      <span className={positive ? "text-emerald-400" : "text-red-400"}>
        {up ? "↑" : "↓"} {Math.abs(pct).toFixed(1)}%
      </span>
      <span className="text-dark-text3">{label}</span>
    </div>
  );
}

interface BigKpiProps {
  label: string;
  kpi: AdsKpi;
  formatter: (n: number) => string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  iconClass: string;
  invert?: boolean;
}
function BigKpi({ label, kpi, formatter, icon: Icon, iconClass, invert }: BigKpiProps) {
  return (
    <div className="card">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] text-dark-text3 font-medium">{label}</span>
        <div className={`w-7 h-7 rounded-md flex items-center justify-center ${iconClass}`}>
          <Icon size={14} />
        </div>
      </div>
      <div className="text-2xl font-bold text-dark-text">{formatter(kpi.value)}</div>
      <DeltaPill pct={kpi.delta_pct} label={kpi.delta_label} invert={invert} />
    </div>
  );
}

interface SparkCardProps {
  label: string;
  kpi: AdsSparklineKpi;
  formatter: (n: number) => string;
  color: string;
}
function SparkCard({ label, kpi, formatter, color }: SparkCardProps) {
  const gradId = `g-${label.replace(/\s/g, "")}`;
  return (
    <div className="card">
      <div className="text-[11px] text-dark-text3 font-medium mb-1">{label}</div>
      <div className="text-xl font-bold text-dark-text mb-1">{formatter(kpi.value)}</div>
      <ResponsiveContainer width="100%" height={50}>
        <AreaChart data={kpi.series} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.4} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <XAxis dataKey="date" hide />
          <Tooltip
            cursor={{ stroke: color, strokeWidth: 1, strokeDasharray: "3 3", opacity: 0.5 }}
            contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 11, padding: "4px 8px" }}
            labelStyle={{ color: "rgb(var(--text-secondary))", fontSize: 10, marginBottom: 2 }}
            itemStyle={{ color: "rgb(var(--text-primary))", padding: 0 }}
            formatter={(v: number) => [formatter(v), label]}
            labelFormatter={(d: string) => d}
          />
          <Area type="monotone" dataKey="value" stroke={color} strokeWidth={1.5}
            fill={`url(#${gradId})`}
            activeDot={{ r: 3, stroke: color, strokeWidth: 2, fill: "rgb(var(--chart-tooltip))" }} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}



function LocationBars({ locations }: { locations: AdsLocation[] }) {
  const palette = ["#6366f1", "#a855f7", "#ec4899", "#06b6d4", "#22c55e"];
  const maxSessions = Math.max(...locations.map(l => l.sessions), 1);
  return (
    <div className="card">
      <h3 className="text-sm font-semibold mb-1">Top Locations</h3>
      <p className="text-[10px] text-dark-text3 mb-3">Sessions by geography — paid traffic</p>
      {locations.length === 0 ? (
        <div className="text-[11px] text-dark-text3 py-6 text-center">No location data</div>
      ) : (
        <div className="space-y-3">
          {/* Header */}
          <div className="flex items-center gap-3 text-[9px] text-dark-text3 uppercase font-bold border-b border-dark-border pb-1.5">
            <span className="flex-1">Country</span>
            <span className="w-28 text-right">Sessions</span>
          </div>
          {locations.map((loc, i) => (
            <div key={loc.name} className="group hover:bg-dark-bg3/20 rounded-lg transition-all px-1 py-0.5">
              <div className="flex items-center gap-3 mb-1">
                <div className="w-2 h-2 rounded-full shrink-0" style={{ background: palette[i % palette.length] }} />
                <span className="text-xs text-dark-text2 flex-1 font-medium">{loc.name}</span>
                <span className="text-[10px] font-bold text-dark-text2 tabular-nums">
                  {fmtNumber(loc.sessions)}
                </span>
              </div>
              <div className="ml-5 h-1.5 bg-dark-bg3 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-700"
                  style={{
                    width: `${(loc.sessions / maxSessions) * 100}%`,
                    background: palette[i % palette.length],
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AdsOverview({ data }: Props) {
  const k   = data.kpis;
  const src = data.data_sources;

  return (
    <>
      {/* ── Section Label ─────────────────────────────────── */}
      <div className="flex items-center justify-between mb-3">
        <div>
          <div className="text-[11px] text-dark-text3 uppercase tracking-wider">Overview</div>
          <div className="text-sm text-dark-text2 font-medium">Current Ad Performance</div>
        </div>
        {src && (
          <span className={`text-[10px] px-1.5 py-0.5 rounded border ${
            src.ga4_connected
              ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
              : "bg-red-500/10 text-red-300 border-red-500/30"
          }`}>
            GA4 {src.ga4_connected ? "live" : "offline"}
          </span>
        )}
      </div>

      {/* ── 4 Real KPI Cards ──────────────────────────────── */}
      <div className="grid grid-cols-4 gap-3 mb-3">
        <BigKpi label="Total Revenue"      kpi={k.total_revenue} formatter={fmtCurrency} icon={TrendingUp}   iconClass="bg-emerald-500/10 text-emerald-400" />
        <BigKpi label="Total Transactions" kpi={k.total_orders}  formatter={fmtNumber}   icon={ShoppingBag}  iconClass="bg-indigo-500/10 text-indigo-400" />
        <BigKpi label="Conversion Rate"    kpi={k.conv_rate}     formatter={fmtPct}      icon={Percent}      iconClass="bg-violet-500/10 text-violet-400" />
        <BigKpi label="Avg Order Value"    kpi={k.aov}           formatter={fmtCurrency} icon={Target}       iconClass="bg-amber-500/10 text-amber-400" />
      </div>

      {/* ── Secondary KPI Strip ───────────────────────────── */}
      <AdsKpiStripExtra kpis={data.extra_kpis} />

      {/* ── Trend Chart + Sparklines ──────────────────────── */}
      <div className="grid grid-cols-[1fr_300px] gap-3 mb-4">
        <div className="card">
          <h3 className="text-sm font-semibold mb-3">Revenue &amp; Sessions Trend</h3>
          <ResponsiveContainer width="100%" height={240}>
            <ComposedChart data={data.trend} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
              <XAxis dataKey="date" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
              <YAxis yAxisId="rev" domain={["auto", "auto"]} tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} />
              <YAxis yAxisId="ses" orientation="right" domain={["auto", "auto"]} tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} />
              <Tooltip
                contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 11 }}
                labelStyle={{ color: "rgb(var(--text-secondary))" }}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar  yAxisId="ses" dataKey="sessions" fill="#3b82f6" name="Sessions" radius={[3,3,0,0]} opacity={0.6} />
              <Line yAxisId="rev" type="monotone" dataKey="revenue" stroke="#22c55e" strokeWidth={2} name="Revenue ($)" dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>

        <div className="grid grid-rows-2 gap-3">
          <SparkCard label="Conversions" kpi={data.sparkline_kpis.conversions} formatter={fmtNumber}   color="#a855f7" />
          <SparkCard label="Sessions"    kpi={data.sparkline_kpis.sessions}    formatter={fmtNumber}   color="#3b82f6" />
        </div>
      </div>

      {/* ── Revenue by Platform + Locations ───────────────── */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        <AdsRevenuePlatformPanel channels={data.revenue_by_channel ?? []} />
        <LocationBars locations={data.top_locations} />
      </div>

      {/* ── Funnel ────────────────────────────────────────── */}
      <AdsFunnel funnel={data.funnel} />
    </>
  );
}
