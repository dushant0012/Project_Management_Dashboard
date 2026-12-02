import { useState } from "react";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis,
  CartesianGrid, Tooltip, Cell, LabelList,
} from "recharts";
import { ShoppingBag } from "lucide-react";
import type { AdsCampaignProduct } from "../../types/ads";

interface Props {
  products: AdsCampaignProduct[];
}

const BAR_PALETTE = ["#3b82f6", "#6366f1", "#22c55e", "#f59e0b", "#ec4899", "#06b6d4"];

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

function fmtUnits(n: number): string {
  return n.toLocaleString("en-US");
}

function ProductCard({ product, accent }: { product: AdsCampaignProduct; accent: string }) {
  const [imgFailed, setImgFailed] = useState(false);
  const showImage = !!product.image_url && !imgFailed;
  const link = product.product_url || "";

  return (
    <div className="bg-dark-bg3 rounded-lg p-3 flex flex-col items-center gap-2">
      <div
        className="w-20 h-20 rounded-md overflow-hidden flex items-center justify-center"
        style={{ background: `${accent}1a`, color: accent }}
      >
        {showImage ? (
          <img
            src={product.image_url}
            alt={product.name}
            className="w-full h-full object-cover"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <ShoppingBag size={32} />
        )}
      </div>

      {link ? (
        <a
          href={link}
          target="_blank"
          rel="noreferrer"
          className="text-xs font-semibold text-dark-text text-center truncate w-full hover:text-indigo-400 transition-colors"
          title={`Open ${product.name} in store`}
        >
          {product.name}
        </a>
      ) : (
        <div
          className="text-xs font-semibold text-dark-text text-center truncate w-full"
          title={product.name}
        >
          {product.name}
        </div>
      )}

      <div className="text-[10px] text-dark-text3">
        <span className="font-bold" style={{ color: accent }}>{fmtUnits(product.units)}</span>
        <span className="ml-1">Units</span>
      </div>
    </div>
  );
}

export default function AdsCampaignProducts({ products }: Props) {
  // "Best Selling" — top 3 by units (matches mockup)
  const bySalesUnits = [...products].sort((a, b) => b.units - a.units).slice(0, 3);
  // "Sales by Product" — bar chart of top 6 by revenue
  const chartData = [...products]
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 6)
    .map((p) => ({ name: p.name.length > 14 ? p.name.slice(0, 13) + "…" : p.name, revenue: p.revenue }));

  if (products.length === 0) {
    return (
      <div className="card mb-4">
        <h3 className="text-sm font-semibold mb-2">Best Selling Products <span className="text-dark-text3 text-[11px] font-normal">(in Campaign)</span></h3>
        <div className="text-[11px] text-dark-text3 py-8 text-center">
          No product-level events from this campaign yet
          <div className="mt-1 text-[10px] text-dark-text3/70">
            (Requires GA4 enhanced e-commerce: view_item / purchase with item params)
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-3 mb-4">
      {/* Best Selling cards */}
      <div className="card">
        <h3 className="text-sm font-semibold mb-3">
          Best Selling Products <span className="text-dark-text3 text-[11px] font-normal">(in Campaign)</span>
        </h3>
        <div className="grid grid-cols-3 gap-2">
          {bySalesUnits.map((p, i) => (
            <ProductCard key={p.sku || p.name} product={p} accent={BAR_PALETTE[i % BAR_PALETTE.length]} />
          ))}
        </div>
      </div>

      {/* Sales by Product chart */}
      <div className="card">
        <h3 className="text-sm font-semibold mb-3">Sales by Product</h3>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={chartData} margin={{ top: 18, right: 10, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
            <XAxis dataKey="name" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
            <YAxis
              tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v) => "$" + (v >= 1000 ? `${(v / 1000).toFixed(0)}K` : v)}
            />
            <Tooltip
              contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 11 }}
              labelStyle={{ color: "rgb(var(--text-secondary))" }}
              formatter={(v: number) => [fmtCurrency(v), "Revenue"]}
            />
            <Bar dataKey="revenue" radius={[4, 4, 0, 0]}>
              {chartData.map((_, i) => (
                <Cell key={i} fill={BAR_PALETTE[i % BAR_PALETTE.length]} />
              ))}
              <LabelList
                dataKey="revenue"
                position="top"
                formatter={(v: number) => fmtCurrency(v)}
                style={{ fontSize: 10, fill: "rgb(var(--text-secondary))" }}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
