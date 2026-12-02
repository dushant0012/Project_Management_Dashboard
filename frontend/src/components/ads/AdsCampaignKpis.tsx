import type { AdsCampaignKpis as KpisShape, AdsKpi } from "../../types/ads";

interface Props { kpis: KpisShape }

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function fmtNumber(n: number): string { return n.toLocaleString("en-US"); }
function fmtPct(n: number):    string { return `${n.toFixed(2)}%`; }

interface CellProps {
  label: string;
  kpi: AdsKpi;
  formatter: (n: number) => string;
}
function Cell({ label, kpi, formatter }: CellProps) {
  const up = kpi.delta_pct >= 0;
  return (
    <div className="card">
      <div className="text-[11px] text-dark-text3 text-center mb-1.5">{label}</div>
      <div className="text-2xl font-bold text-center text-dark-text">{formatter(kpi.value)}</div>
      <div className="text-[10px] mt-1 text-center">
        <span className={up ? "text-emerald-400" : "text-red-400"}>
          {up ? "↑" : "↓"} {Math.abs(kpi.delta_pct).toFixed(1)}%
        </span>
        <span className="text-dark-text3 ml-1">{kpi.delta_label}</span>
      </div>
    </div>
  );
}

export default function AdsCampaignKpis({ kpis }: Props) {
  return (
    <div className="grid grid-cols-3 gap-3 mb-4">
      <Cell label="Total Revenue"    kpi={kpis.total_revenue} formatter={fmtCurrency} />
      <Cell label="Total Orders"     kpi={kpis.total_orders}  formatter={fmtNumber} />
      <Cell label="Conversion Rate"  kpi={kpis.conv_rate}     formatter={fmtPct} />
    </div>
  );
}
