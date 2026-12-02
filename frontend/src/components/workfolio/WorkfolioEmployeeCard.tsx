import React from "react";
import { WorkfolioEmployee } from "../../types/workfolio";
import { fmtHrs, fmtMin, pct, scoreClass } from "../../utils/workfolioCalculations";

interface Props {
  employee: WorkfolioEmployee;
  onClick: () => void;
}

export default function WorkfolioEmployeeCard({ employee, onClick }: Props) {
  const s = employee.stats;
  
  const pW = pct(s.p, s.trackedTotal);
  const nW = pct(s.n, s.trackedTotal);
  const uW = pct(s.u, s.trackedTotal);

  const getScoreColorClass = (score: number) => {
    if (s.trackedTotal === 0) return "text-dark-text3";
    const cls = scoreClass(score);
    if (cls === "good") return "text-[#1e9e6a]";
    if (cls === "mid") return "text-[#b8860a]";
    return "text-[#c8433e]";
  };

  return (
    <div
      onClick={onClick}
      className="bg-dark-bg2/40 border border-dark-border/80 hover:border-indigo-500/50 hover:bg-dark-bg/60 rounded-xl p-4 shadow-md cursor-pointer transition-all hover:-translate-y-0.5 select-none flex flex-col justify-between"
    >
      <div>
        <div className="flex justify-between items-start gap-2 mb-2.5">
          <div className="text-sm font-bold text-dark-text line-clamp-1">
            {employee.name}
          </div>
          <div className={`text-lg font-extrabold ${getScoreColorClass(s.score)}`}>
            {s.trackedTotal > 0 ? `${s.score}%` : "—"}
          </div>
        </div>

        <div className="text-[11px] text-dark-text3 mb-3.5 font-sans leading-relaxed">
          {fmtHrs(s.totalWork)} worked · {s.workedDays}/{s.totalDays} days active · {fmtMin(s.totalIdle)} idle
        </div>

        {/* Dynamic 3-color productivity bar */}
        <div className="h-1.5 rounded-full bg-dark-border/40 overflow-hidden flex mb-3.5">
          {s.trackedTotal > 0 ? (
            <>
              <div style={{ width: `${pW}%`, backgroundColor: "#1e9e6a" }} className="h-full" />
              <div style={{ width: `${nW}%`, backgroundColor: "#b8860a" }} className="h-full" />
              <div style={{ width: `${uW}%`, backgroundColor: "#c8433e" }} className="h-full" />
            </>
          ) : (
            <div className="w-full h-full bg-dark-border/30" />
          )}
        </div>
      </div>

      {/* Tags strip */}
      <div className="flex flex-wrap gap-1.5 mt-auto">
        {s.workedDays === 0 ? (
          <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider bg-dark-border/40 text-dark-text3">
            No activity
          </span>
        ) : (
          <>
            {s.trackedTotal > 0 && s.score < 60 && (
              <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider bg-[#c8433e]/10 text-[#c8433e] border border-[#c8433e]/20">
                Needs review
              </span>
            )}
            {s.trackedTotal > 0 && s.score >= 60 && s.score < 80 && (
              <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider bg-[#b8860a]/10 text-[#b8860a] border border-[#b8860a]/20">
                Watch
              </span>
            )}
            {s.trackedTotal > 0 && s.score >= 80 && (
              <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider bg-[#1e9e6a]/10 text-[#1e9e6a] border border-[#1e9e6a]/20">
                On track
              </span>
            )}
            {s.unsureDays > 0 && (
              <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider bg-[#b8860a]/10 text-[#b8860a] border border-[#b8860a]/20">
                {s.unsureDays} unsure day{s.unsureDays > 1 ? "s" : ""}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}
