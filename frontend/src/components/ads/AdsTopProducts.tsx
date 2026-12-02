import ColorableTable from "../table/ColorableTable";
﻿import type { AdsTopProduct } from "../../types/ads";

interface Props {
  products?: AdsTopProduct[];
}

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

export default function AdsTopProducts({ products }: Props) {
  const rows = products ?? [];
  return (
    <div className="card">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold">Top Products from Ad Clicks</h3>
        <span className="text-[10px] text-dark-text3">Paid traffic · GA4 item events</span>
      </div>

      {rows.length === 0 ? (
        <div className="text-[11px] text-dark-text3 py-8 text-center">
          No item-level events from paid traffic in this period
          <div className="mt-1 text-[10px] text-dark-text3/70">
            (Requires GA4 enhanced e-commerce events: view_item / add_to_cart / purchase)
          </div>
        </div>
      ) : (
        <ColorableTable id="AdsTopProducts-1"><table className="w-full text-xs">
          <thead>
            <tr className="text-dark-text3 border-b-2 border-dark-border">
              <th className="text-left py-2.5 font-semibold">Product</th>
              <th className="text-right py-2.5 font-semibold">Views</th>
              <th className="text-right py-2.5 font-semibold">ATC</th>
              <th className="text-right py-2.5 font-semibold">ATC %</th>
              <th className="text-right py-2.5 font-semibold">Units</th>
              <th className="text-right py-2.5 font-semibold">Revenue</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p, i) => (
              <tr key={`${p.sku || p.name}-${i}`} className="border-b border-dark-border/50 h-10">
                <td className="py-2 pr-2">
                  <div className="text-dark-text font-medium truncate max-w-[280px]" title={p.name}>
                    {p.name}
                  </div>
                  {p.sku && <div className="text-[10px] text-dark-text3">{p.sku}</div>}
                </td>
                <td className="text-right text-dark-text2">{fmtNum(p.views)}</td>
                <td className="text-right text-dark-text2">{fmtNum(p.atc)}</td>
                <td className="text-right text-violet-400">{p.atc_rate.toFixed(1)}%</td>
                <td className="text-right text-dark-text2">{fmtNum(p.units)}</td>
                <td className="text-right text-emerald-400 font-bold">{fmtCurrency(p.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table></ColorableTable>
      )}
    </div>
  );
}
