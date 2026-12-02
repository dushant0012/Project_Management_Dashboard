import React, { useState } from "react";
import { WorkfolioEmployee } from "../../types/workfolio";
import { pct } from "../../utils/workfolioCalculations";
import WorkfolioAppUsageTable from "./WorkfolioAppUsageTable";

interface Props {
  employee: WorkfolioEmployee;
}

export default function WorkfolioDailyBreakdown({ employee }: Props) {
  const [openDays, setOpenDays] = useState<Record<number, boolean>>({});

  const toggleDay = (idx: number) => {
    setOpenDays((prev) => ({
      ...prev,
      [idx]: !prev[idx],
    }));
  };

  const days = employee.emp.days || [];
  const appDays = employee.emp.appDays || {};

  const getStatusPillClass = (status: string) => {
    if (status === "Productive") return "bg-[#1e9e6a]/15 text-[#1e9e6a] border border-[#1e9e6a]/20";
    if (status === "Unproductive") return "bg-[#c8433e]/15 text-[#c8433e] border border-[#c8433e]/20";
    return "bg-dark-border/40 text-dark-text3 border border-dark-border/20";
  };

  return (
    <div className="space-y-2 select-none">
      {days.map((d, idx) => {
        const ad = appDays[d.date] || { p: 0, n: 0, u: 0, apps: [] };
        const tot = ad.p + ad.n + ad.u;
        const pW = pct(ad.p, tot);
        const nW = pct(ad.n, tot);
        const uW = pct(ad.u, tot);

        const isOpen = !!openDays[idx];

        // Format date string (e.g. "2026-08-03" -> "Mon, Aug 3")
        let formattedDate = d.date;
        try {
          formattedDate = new Date(d.date + "T00:00:00").toLocaleDateString("en-US", {
            weekday: "short",
            month: "short",
            day: "numeric",
          });
        } catch (e) {
          // Fallback
        }

        return (
          <div
            key={idx}
            className={`border border-dark-border/80 rounded-lg overflow-hidden bg-dark-bg2/30 transition-all ${
              isOpen ? "border-dark-border bg-dark-bg2/60 shadow-md" : ""
            }`}
          >
            {/* Header */}
            <div
              onClick={() => toggleDay(idx)}
              className="flex items-center gap-3 p-3 cursor-pointer hover:bg-dark-bg2/80 transition-colors"
            >
              <span className={`text-[10px] text-dark-text3 transition-transform duration-150 ${isOpen ? "rotate-90" : ""}`}>
                ▶
              </span>
              <span className="text-xs font-bold text-dark-text w-24 shrink-0">{formattedDate}</span>
              <span className={`text-[9px] font-extrabold uppercase px-2 py-0.5 rounded-full shrink-0 ${getStatusPillClass(d.status)}`}>
                {d.status}
              </span>
              <span className="text-xs text-dark-text w-20 shrink-0 font-medium">{d.work}</span>
              
              {/* Daily segment bar */}
              <div className="flex-1 h-2 rounded-full bg-dark-border/30 overflow-hidden flex max-w-md">
                {tot > 0 ? (
                  <>
                    <div style={{ width: `${pW}%`, backgroundColor: "#1e9e6a" }} className="h-full" />
                    <div style={{ width: `${nW}%`, backgroundColor: "#b8860a" }} className="h-full" />
                    <div style={{ width: `${uW}%`, backgroundColor: "#c8433e" }} className="h-full" />
                  </>
                ) : (
                  <div className="w-full h-full bg-dark-border/20" />
                )}
              </div>
            </div>

            {/* Collapsible App usage detail */}
            {isOpen && (
              <div className="p-3 border-t border-dark-border/20 bg-dark-bg2/20">
                {d.issue && d.issue !== "—" && (
                  <div className="text-xs font-semibold text-red-500 bg-red-500/5 border border-red-500/10 rounded px-2.5 py-1.5 mb-2.5 max-w-fit">
                    {d.issue}
                  </div>
                )}
                <WorkfolioAppUsageTable apps={ad.apps} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
