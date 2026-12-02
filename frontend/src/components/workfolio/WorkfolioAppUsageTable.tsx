import ColorableTable from "../table/ColorableTable";
import React from "react";
import { WorkfolioAppEntry } from "../../types/workfolio";

interface Props {
  apps: WorkfolioAppEntry[];
}

export default function WorkfolioAppUsageTable({ apps }: Props) {
  if (!apps || apps.length === 0) {
    return (
      <div className="text-xs text-dark-text3 italic py-2 px-3">
        No app usage recorded for this day.
      </div>
    );
  }

  const sortedApps = [...apps].sort((a, b) => b.durMin - a.durMin);

  const getClassColor = (cls: string) => {
    if (cls === "Productive") return "bg-[#1e9e6a]";
    if (cls === "Neutral") return "bg-[#b8860a]";
    return "bg-[#c8433e]";
  };

  const isUrl = (str: string) => {
    return !/\s/.test(str) && str.includes(".");
  };

  return (
    <div className="overflow-x-auto mt-2">
      <ColorableTable id="WorkfolioAppUsageTable-1"><table className="w-full text-left text-xs border-collapse">
        <thead>
          <tr className="border-b-2 border-dark-border text-dark-text3 font-semibold uppercase tracking-wider text-[10px] font-mono">
            <th className="py-2.5 px-2">APP / SITE</th>
            <th className="py-2.5 px-2 text-right">DURATION</th>
            <th className="py-2.5 px-2 text-right">CLASS</th>
          </tr>
        </thead>
        <tbody>
          {sortedApps.map((a, idx) => (
            <tr key={idx} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 text-dark-text text-[11.5px] h-10">
              <td className="py-2 px-2 font-sans truncate max-w-[280px] text-dark-text" title={a.app}>
                {isUrl(a.app) ? (
                  <a
                    href={a.app.startsWith("http") ? a.app : `https://${a.app}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-indigo-600 hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-300 hover:underline transition-colors"
                  >
                    {a.app}
                  </a>
                ) : (
                  a.app
                )}
              </td>
              <td className="py-2 px-2 text-right font-mono text-dark-text2">{a.dur}</td>
              <td className="py-2 px-2 text-right">
                <span className="inline-flex items-center gap-1.5 justify-end">
                  <span className={`w-1.5 h-1.5 rounded-full ${getClassColor(a.cls)}`} />
                  <span className="text-[10px] font-semibold text-dark-text2">{a.cls}</span>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table></ColorableTable>
    </div>
  );
}
