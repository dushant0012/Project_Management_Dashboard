import ColorableTable from "./table/ColorableTable";
import type { SkuAnalysis } from "../types";
import PageSkeleton from "./ui/PageSkeleton";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import { SkChart, SkKpiTile, SkTable } from "./ui/SkeletonPrimitives";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { Palette, Ruler, TrendingUp } from "lucide-react";

interface Props {
  data: SkuAnalysis | null;
}

const COLOR_PALETTE = [
  "#6366f1", "#8b5cf6", "#06b6d4", "#22c55e", "#f59e0b",
  "#ef4444", "#ec4899", "#14b8a6", "#f97316", "#84cc16",
  "#a855f7", "#0ea5e9", "#10b981", "#eab308", "#f43f5e",
];

export default function SkuAnalysisPanel({ data }: Props) {
  if (!data) {
    return (
      <PageLoadingBoundary compact loading skeleton={<SkuAnalysisSkeleton />}>{null}</PageLoadingBoundary>
    );
  }

  if (data.best_colors.length === 0 && data.best_sizes.length === 0) {
    return <PageLoadingBoundary compact loading={!data} skeleton={<SkuAnalysisSkeleton />}>{(
      <div className="card text-center py-16">
        <Package size={32} className="text-dark-text3 opacity-30 mx-auto mb-3" />
        <p className="text-sm font-semibold text-dark-text2 mb-1">No SKU data yet</p>
        <p className="text-xs text-dark-text3">
          Variant data will appear once Shopify products are synced. Open a product card to fetch its data.
        </p>
      </div>
    )}</PageLoadingBoundary>;
  }

  return <PageLoadingBoundary compact loading={!data} skeleton={<SkuAnalysisSkeleton />}>{(
    <div className="space-y-5">
      {/* Summary */}
      <div className="grid grid-cols-2 gap-4">
        <div className="card border-t-[3px] border-violet-500">
          <div className="text-[10px] text-dark-text3 font-medium mb-1">Unique Colors</div>
          <div className="text-2xl font-bold text-violet-400">{data.total_colors}</div>
        </div>
        <div className="card border-t-[3px] border-cyan-500">
          <div className="text-[10px] text-dark-text3 font-medium mb-1">Unique Sizes</div>
          <div className="text-2xl font-bold text-cyan-400">{data.total_sizes}</div>
        </div>
      </div>

      {/* Best Colors Chart + Table */}
      <div className="grid grid-cols-2 gap-4">
        <div className="card">
          <div className="flex items-center gap-2 mb-3">
            <Palette size={14} className="text-violet-400" />
            <h3 className="text-sm font-semibold">Best Selling Colors</h3>
          </div>
          {data.best_colors.length > 0 ? (
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={data.best_colors.slice(0, 10)} layout="vertical" margin={{ left: 80 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                <XAxis type="number" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} />
                <YAxis dataKey="color" type="category" tick={{ fontSize: 10, fill: "rgb(var(--text-secondary))" }} width={75} />
                <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 11 }} />
                <Bar dataKey="units_sold" name="Units Sold" radius={[0, 4, 4, 0]}>
                  {data.best_colors.slice(0, 10).map((_, i) => (
                    <Cell key={i} fill={COLOR_PALETTE[i % COLOR_PALETTE.length]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-[280px] flex items-center justify-center text-dark-text3 text-xs">No color data</div>
          )}
        </div>

        <div className="card">
          <div className="flex items-center gap-2 mb-3">
            <Ruler size={14} className="text-cyan-400" />
            <h3 className="text-sm font-semibold">Best Selling Sizes</h3>
          </div>
          {data.best_sizes.length > 0 ? (
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={data.best_sizes.slice(0, 10)} layout="vertical" margin={{ left: 60 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                <XAxis type="number" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} />
                <YAxis dataKey="size" type="category" tick={{ fontSize: 10, fill: "rgb(var(--text-secondary))" }} width={55} />
                <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 11 }} />
                <Bar dataKey="units_sold" name="Units Sold" radius={[0, 4, 4, 0]}>
                  {data.best_sizes.slice(0, 10).map((_, i) => (
                    <Cell key={i} fill={COLOR_PALETTE[(i + 5) % COLOR_PALETTE.length]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-[280px] flex items-center justify-center text-dark-text3 text-xs">No size data</div>
          )}
        </div>
      </div>

      {/* Tables */}
      <div className="grid grid-cols-2 gap-4">
        <div className="card">
          <h3 className="text-sm font-semibold mb-3">Color Breakdown</h3>
          <div className="max-h-72 overflow-y-auto">
            <ColorableTable id="SkuAnalysisPanel-1"><table className="w-full text-xs">
              <thead className="sticky top-0 bg-dark-bg2">
                <tr className="text-dark-text3 border-b-2 border-dark-border">
                  <th className="text-left py-2.5">Color</th>
                  <th className="text-right py-2.5">Units Sold</th>
                  <th className="text-right py-2.5">Inventory</th>
                </tr>
              </thead>
              <tbody>
                {data.best_colors.map((c, i) => (
                  <tr key={c.color} className="border-b border-dark-border/50 h-10">
                    <td className="py-2 flex items-center gap-2">
                      <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: COLOR_PALETTE[i % COLOR_PALETTE.length] }} />
                      {c.color}
                    </td>
                    <td className="text-right font-semibold text-emerald-400">{c.units_sold.toLocaleString()}</td>
                    <td className="text-right text-dark-text3">{c.inventory.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>
        </div>

        <div className="card">
          <h3 className="text-sm font-semibold mb-3">Size Breakdown</h3>
          <div className="max-h-72 overflow-y-auto">
            <ColorableTable id="SkuAnalysisPanel-2"><table className="w-full text-xs">
              <thead className="sticky top-0 bg-dark-bg2">
                <tr className="text-dark-text3 border-b-2 border-dark-border">
                  <th className="text-left py-2.5">Size</th>
                  <th className="text-right py-2.5">Units Sold</th>
                  <th className="text-right py-2.5">Inventory</th>
                </tr>
              </thead>
              <tbody>
                {data.best_sizes.map((s, i) => (
                  <tr key={s.size} className="border-b border-dark-border/50 h-10">
                    <td className="py-2 flex items-center gap-2">
                      <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: COLOR_PALETTE[(i + 5) % COLOR_PALETTE.length] }} />
                      {s.size}
                    </td>
                    <td className="text-right font-semibold text-emerald-400">{s.units_sold.toLocaleString()}</td>
                    <td className="text-right text-dark-text3">{s.inventory.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>
        </div>
      </div>
    </div>
  )}</PageLoadingBoundary>;
}

function SkuAnalysisSkeleton() {
  return (
    <PageSkeleton name="SKU analysis" className="!min-h-0">
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-4"><SkKpiTile height={85} /><SkKpiTile height={85} /></div>
        <div className="grid grid-cols-2 gap-4"><SkChart height={280} type="bar" /><SkChart height={240} type="bar" /></div>
        <div className="grid grid-cols-2 gap-4">
          {["Color", "Size"].map(label => <SkTable key={label} columns={[{ key: "variant", label, kind: "text" }, { key: "units", label: "Units Sold", kind: "number" }, { key: "inventory", label: "Inventory", kind: "number" }]} rows={5} />)}
        </div>
      </div>
    </PageSkeleton>
  );
}

function Package(props: any) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" {...props}><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>;
}
