import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { useCallback, useEffect, useRef, useState } from "react";
import { returnsWorkspaceApi, type CompletionTotals, type ReturnSummary } from "../../lib/returnsWorkspaceApi";
import ColumnPill from "../ColumnPill";
import { completionMoney } from "./ReturnCompletionSummary";

/** Week view for the Activity tab: completed returns and exchanges per day, split by type, with dollar value. */
export default function ReturnsActivityBreakdown({ days }: { days: { key: string; label: string; dateLabel: string; dateValue: string }[] }) {
  const [data, setData] = useState<ReturnSummary | null>(null);
  const [error, setError] = useState(false);
  const revision = useRef(0);
  const start = days[0]?.dateValue || "";
  const end = days[days.length - 1]?.dateValue || "";
  const load = useCallback(async () => {
    if (!start || !end) return;
    const request = ++revision.current;
    try {
      const result = await returnsWorkspaceApi.summary({ start, end });
      if (request !== revision.current) return;
      setData(result);
      setError(false);
    } catch {
      if (request === revision.current) setError(true);
    }
  }, [start, end]);
  useEffect(() => {
    void load();
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    window.addEventListener("sop_returns_updated", refresh);
    return () => { revision.current++; window.removeEventListener("sop_returns_updated", refresh); };
  }, [load]);

  const byDate = new Map((data?.days || []).map(day => [day.date, day]));
  const rows: { label: string; pick: (day: ReturnSummary["days"][number]) => CompletionTotals; total?: CompletionTotals; strong?: boolean }[] = [
    { label: "Returns", pick: day => day.returns, total: data?.returns },
    { label: "Exchanges", pick: day => day.exchanges, total: data?.exchanges },
    { label: "Total", pick: day => day.total, total: data?.total, strong: true },
  ];

  return (
    <div className="mt-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <ColumnPill label="Returns vs exchanges" tone="indigo" size="sm" />
        {error && <button type="button" onClick={() => void load()} className="text-xs text-dark-text3 underline">Could not load, retry</button>}
      </div>
      <div className="overflow-x-auto theme-scrollbar">
        <ColorableTable id="ReturnsActivityBreakdown-1"><table className="w-full min-w-[760px] table-fixed border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th scope="col" className="w-[140px] px-2 pb-1.5 text-left"><ColumnPill label="Type" tone="slate" size="sm" /></th>
              {days.map(day => <th key={day.key} scope="col" className="px-1 pb-1.5 text-center text-[10px] font-semibold uppercase tracking-wider text-dark-text3">{day.label}<div className="font-medium normal-case tracking-normal opacity-70">{day.dateLabel}</div></th>)}
              <th scope="col" className="w-[120px] px-1 pb-1.5 text-center text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Week</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.label} className={row.strong ? "font-semibold text-dark-text" : "text-dark-text2"}>
                <th scope="row" className="border-t border-dark-border px-2 py-2.5 text-left text-[10px] font-semibold">{row.label}</th>
                {days.map(day => {
                  const entry = byDate.get(day.dateValue);
                  const totals = entry ? row.pick(entry) : null;
                  const count = totals ? totals.completion_count ?? totals.count : 0;
                  return (
                    <td key={day.key} className="border-t border-dark-border/50 px-1 py-2 text-center tabular-nums">
                      <div className={count ? "" : "text-dark-text3/60"}>{count}</div>
                      <div className={`text-[11px] ${count ? "text-emerald-600 dark:text-emerald-400" : "text-dark-text3/60"}`}>{totals ? completionMoney(totals) : "$0.00"}</div>
                    </td>
                  );
                })}
                <td className="border-t border-dark-border/50 px-1 py-2 text-center tabular-nums">
                  <div>{row.total ? row.total.completion_count ?? row.total.count : 0}</div>
                  <div className="text-[11px] text-emerald-600 dark:text-emerald-400">{row.total ? completionMoney(row.total) : "$0.00"}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table></ColorableTable>
      </div>
    </div>
  );
}
