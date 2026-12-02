import React from "react";
import { KpiItem } from "../../utils/workfolioCalculations";

interface Props {
  kpis: KpiItem[];
}

export default function WorkfolioKpiCards({ kpis }: Props) {
  return (
    <div className="grid grid-cols-5 max-md:grid-cols-2 gap-3 mb-6">
      {kpis.map((k, idx) => (
        <div
          key={idx}
          className={`bg-dark-bg2/40 border border-dark-border/80 rounded-xl p-4 shadow-md flex flex-col justify-between ${
            k.flag ? "border-red-500/50 bg-red-500/5" : ""
          }`}
        >
          <div>
            <div className="text-[10px] text-dark-text3 font-bold uppercase tracking-wider mb-2 font-mono">
              {k.label}
            </div>
            <div
              className={`text-2xl font-extrabold tracking-tight ${
                k.flag ? "text-red-500" : "text-dark-text"
              }`}
            >
              {k.value}
            </div>
          </div>
          <div className="text-xs text-dark-text3 mt-1.5 font-sans">{k.sub}</div>
        </div>
      ))}
    </div>
  );
}
