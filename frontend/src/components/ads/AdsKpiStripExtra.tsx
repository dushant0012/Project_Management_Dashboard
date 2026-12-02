import { MousePointerClick, Users, Activity, Clock } from "lucide-react";
import type { AdsExtraKpis, AdsKpi } from "../../types/ads";

interface Props { kpis?: AdsExtraKpis }

function fmtPct(n: number):    string { return `${n.toFixed(1)}%`; }
function fmtNum(n: number):    string { return n.toLocaleString("en-US"); }
function fmtSecs(n: number):   string {
  if (n >= 60) return `${Math.floor(n / 60)}m ${Math.round(n % 60)}s`;
  return `${Math.round(n)}s`;
}

interface CellProps {
  label: string;
  kpi: AdsKpi;
  formatter: (n: number) => string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  iconClass: string;
}
function Cell({ label, kpi, formatter, icon: Icon, iconClass }: CellProps) {
  const up = kpi.delta_pct >= 0;
  return (
    <div className="card">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[10px] text-dark-text3 font-medium">{label}</span>
        <div className={`w-5 h-5 rounded-md flex items-center justify-center ${iconClass}`}>
          <Icon size={11} />
        </div>
      </div>
      <div className="text-base font-bold text-dark-text">{formatter(kpi.value)}</div>
      <div className="text-[10px] mt-0.5 flex items-center gap-1">
        <span className={up ? "text-emerald-400" : "text-red-400"}>
          {up ? "↑" : "↓"} {Math.abs(kpi.delta_pct).toFixed(1)}%
        </span>
        <span className="text-dark-text3 truncate">{kpi.delta_label}</span>
      </div>
    </div>
  );
}

export default function AdsKpiStripExtra({ kpis }: Props) {
  if (!kpis) return null;
  return (
    <div className="grid grid-cols-4 gap-3 mb-4">
      <Cell label="Sessions from Ads"    kpi={kpis.sessions_from_ads}    formatter={fmtNum}  icon={MousePointerClick} iconClass="bg-blue-500/10 text-blue-400" />
      <Cell label="Returning Users"      kpi={kpis.returning_rate}       formatter={fmtPct}  icon={Users}             iconClass="bg-cyan-500/10 text-cyan-400" />
      <Cell label="Engagement Rate"      kpi={kpis.engagement_rate}      formatter={fmtPct}  icon={Activity}          iconClass="bg-violet-500/10 text-violet-400" />
      <Cell label="Avg Session Duration" kpi={kpis.avg_session_duration} formatter={fmtSecs} icon={Clock}             iconClass="bg-amber-500/10 text-amber-400" />
    </div>
  );
}
