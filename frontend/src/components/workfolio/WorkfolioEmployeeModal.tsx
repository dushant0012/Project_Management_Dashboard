import React, { useEffect } from "react";
import { WorkfolioEmployee } from "../../types/workfolio";
import { fmtHrs, fmtMin, buildEmployeeInsights } from "../../utils/workfolioCalculations";
import WorkfolioDailyBreakdown from "./WorkfolioDailyBreakdown";

interface Props {
  employee: WorkfolioEmployee | null;
  onClose: () => void;
}

export default function WorkfolioEmployeeModal({ employee, onClose }: Props) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  if (!employee) return null;

  const s = employee.stats;
  const insights = buildEmployeeInsights(employee);

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="tdo-dialog-scrim fixed inset-0 bg-slate-900/40 dark:bg-black/60 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* Modal Box */}
      <div className="relative w-full max-w-2xl max-h-[94vh] bg-dark-bg border border-dark-border/80 rounded-2xl shadow-xl overflow-hidden flex flex-col z-10 transition-all select-none">
        
        {/* Header */}
        <div className="flex justify-between items-start p-5 border-b border-dark-border/40 shrink-0">
          <div>
            <h2 className="text-xl font-bold text-dark-text">{employee.name}</h2>
            <div className="text-xs text-dark-text3 mt-1 font-sans">
              {s.workedDays}/{s.totalDays} days active · {fmtHrs(s.totalWork)} worked · {fmtMin(s.totalIdle)} idle time
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg border border-dark-border/60 hover:bg-dark-bg3/30 flex items-center justify-center text-dark-text3 hover:text-dark-text transition-colors text-sm"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          
          {/* Summary Insight Box */}
          <div
            className={`rounded-xl border p-4 text-xs leading-relaxed ${
              insights.warn
                ? "bg-[#fbeae9] dark:bg-[#c8433e]/15 border-[#f2cfcd] dark:border-[#c8433e]/40 text-dark-text"
                : "bg-[#eaf0fe] dark:bg-[#2f5fdb]/15 border-[#d6e2fb] dark:border-[#2f5fdb]/40 text-dark-text"
            }`}
          >
            <div className="font-bold flex items-center gap-1.5 mb-2 text-[12.5px] text-dark-text">
              <span>{insights.warn ? "⚠" : "✓"}</span>
              <span>Summary</span>
            </div>
            <ul className="list-disc list-inside space-y-1.5 text-dark-text2 font-sans pl-1">
              {insights.list.map((item, idx) => (
                <li key={idx} dangerouslySetInnerHTML={{ __html: item }} />
              ))}
            </ul>
          </div>

          {/* Metric Strip */}
          <div className="grid grid-cols-4 gap-2.5">
            <div className="bg-dark-bg2/40 border border-dark-border/80 rounded-xl p-3.5 flex flex-col justify-between shadow-sm">
              <div className="text-[10px] text-dark-text3 uppercase font-bold tracking-wider font-mono">
                Productivity
              </div>
              <div
                className={`text-lg font-extrabold mt-1 ${
                  s.trackedTotal === 0
                    ? "text-dark-text3"
                    : s.score >= 80
                    ? "text-[#1e9e6a]"
                    : s.score >= 60
                    ? "text-[#b8860a]"
                    : "text-[#c8433e]"
                }`}
              >
                {s.trackedTotal > 0 ? `${s.score}%` : "—"}
              </div>
            </div>

            <div className="bg-dark-bg2/40 border border-dark-border/80 rounded-xl p-3.5 flex flex-col justify-between shadow-sm">
              <div className="text-[10px] text-dark-text3 uppercase font-bold tracking-wider font-mono">
                Productive
              </div>
              <div className="text-lg font-extrabold mt-1 text-dark-text">
                {fmtMin(s.p)}
              </div>
            </div>

            <div className="bg-dark-bg2/40 border border-dark-border/80 rounded-xl p-3.5 flex flex-col justify-between shadow-sm">
              <div className="text-[10px] text-dark-text3 uppercase font-bold tracking-wider font-mono">
                Neutral
              </div>
              <div className="text-lg font-extrabold mt-1 text-dark-text">
                {fmtMin(s.n)}
              </div>
            </div>

            <div className="bg-dark-bg2/40 border border-dark-border/80 rounded-xl p-3.5 flex flex-col justify-between shadow-sm">
              <div className="text-[10px] text-dark-text3 uppercase font-bold tracking-wider font-mono">
                Unproductive
              </div>
              <div className="text-lg font-extrabold mt-1 text-dark-text">
                {fmtMin(s.u)}
              </div>
            </div>
          </div>

          {/* Daily Breakdown Accordion */}
          <div>
            <h3 className="text-[10px] font-extrabold uppercase tracking-wider text-dark-text3 font-mono mb-2.5">
              Daily breakdown — click a day to see app usage
            </h3>
            <WorkfolioDailyBreakdown employee={employee} />
          </div>

        </div>
      </div>
    </div>
  );
}
