import ColorableTable from "../table/ColorableTable";
import { useCallback, useEffect, useRef, useState } from "react";
import { returnsWorkspaceApi, type CompletionTotals, type ReturnSummary } from "../../lib/returnsWorkspaceApi";
import type { ReturnDateRange } from "../../lib/returnDates";
import { formatReturnDate, formatReturnMoney } from "../../lib/returnFormatting";
import ColumnPill from "../ColumnPill";
import ReturnInfo from "./ReturnInfo";

export function completionMoney(total: CompletionTotals): string {
  const values = Object.entries(total.by_currency).map(([currency, amount]) => formatReturnMoney(amount, currency));
  return values.length ? values.join(" + ") : formatReturnMoney(0);
}

export function completionItems(total: CompletionTotals): string {
  return `${total.item_count} ${total.item_count === 1 ? "item" : "items"}`;
}

function completionValue(total: CompletionTotals): string {
  return `${completionMoney(total)} · ${total.completion_count ?? total.count}`;
}

function processedBy(people: ReturnSummary["people"]): string {
  return [...new Set(people.map(person => person.name.trim()).filter(name => name && !/^Unattributed(?: \(Redo\))?$/.test(name)))].join(", ") || "—";
}

export default function ReturnCompletionSummary({ range, onMetadata }: {
  range: ReturnDateRange;
  onMetadata?: (timezone: string) => void;
}) {
  const [data, setData] = useState<ReturnSummary | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const revision = useRef(0);
  const metadataRef = useRef(onMetadata);
  metadataRef.current = onMetadata;
  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true);
    try {
      const result = await returnsWorkspaceApi.summary(range);
      if (request !== revision.current) return;
      setData(result);
      setError("");
      metadataRef.current?.(result.timezone);
    } catch (err) {
      if (request === revision.current) setError(err instanceof Error ? err.message : "Could not load completion summary");
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [range.start, range.end]);
  useEffect(() => {
    void load();
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    const interval = window.setInterval(refresh, 60000);
    window.addEventListener("sop_returns_updated", refresh);
    window.addEventListener("focus", refresh);
    return () => { revision.current++; window.clearInterval(interval); window.removeEventListener("sop_returns_updated", refresh); window.removeEventListener("focus", refresh); };
  }, [load]);
  return (
    <section aria-label="Combined daily completions" aria-busy={loading} className="min-w-0 rounded-md border border-dark-border bg-dark-bg2">
      <div className="flex items-center justify-between gap-3 border-b border-dark-border px-4 py-3">
        <h3 className="text-sm font-bold text-dark-text">Daily completions</h3>
        <div className="flex items-center gap-2">
          {loading && <span role="status" className="text-xs text-dark-text3">Refreshing…</span>}
          <ReturnInfo label="About completion totals">
            <span className="block">Counts are completed return/exchange actions. A mixed case includes one of each; linked duplicate actions count once.</span>
            <span className="mt-2 block">Only recorded resolutions are included. Where no value is recorded, $0.00 is shown; it does not establish the value of unrecorded historical work. Item totals include known quantities only. An unknown processor is shown as —.</span>
            {data && <span className="mt-2 block">{data.timezone} · {data.start_date === "0001-01-01" ? "All time" : `${formatReturnDate(data.start_date)} – ${formatReturnDate(data.end_date)}`}</span>}
            {data?.warnings.map((warning, index) => <span key={index} className="mt-2 block">{warning === "A mixed return and exchange counts once in Total and once in each applicable type." ? "Legacy case totals count a mixed return and exchange as one case; this table shows two actions." : warning}</span>)}
          </ReturnInfo>
        </div>
      </div>
      {error && <div role="alert" className="flex items-center gap-2 px-4 py-3 text-xs text-dark-text2">Could not refresh completions.<ReturnInfo label="Completion loading details">{error}{data && " Showing the last loaded summary."}</ReturnInfo><button type="button" onClick={() => void load()} className="btn-secondary">Retry</button></div>}
      {data && <>
        <div className="overflow-x-auto custom-scrollbar">
          <ColorableTable id="ReturnCompletionSummary-1"><table aria-label="Completion totals by source" className="w-full min-w-[640px] table-fixed text-xs">
            <colgroup><col className="w-28" /><col /><col /><col /></colgroup>
            <thead className="bg-dark-bg2"><tr>{["Source", "Returns ($ · count)", "Exchanges ($ · count)", "Total ($ · count)"].map((label, index) => <th key={label} scope="col" className={`whitespace-nowrap px-2 py-2.5 text-center`}><ColumnPill label={label} /></th>)}</tr></thead>
            <tbody>{([["Redo", data.by_source.redo], ["Manual", data.by_source.manual], ["Total", data]] as const).map(([label, source]) => <tr key={label} className={`border-t border-dark-border ${label === "Total" ? "bg-dark-bg2 font-semibold text-dark-text" : "text-dark-text2"}`}>
              <th scope="row" className="px-2 py-2.5 text-center font-semibold">{label}</th>
              <td className="whitespace-nowrap px-2 py-2 text-center tabular-nums">{completionValue(source.returns)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-center tabular-nums">{completionValue(source.exchanges)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-center tabular-nums">{completionValue(source.total)}</td>
            </tr>)}</tbody>
          </table></ColorableTable>
        </div>
        <div className="flex flex-wrap justify-center gap-x-6 gap-y-1 border-y border-dark-border px-3 py-3 text-xs text-dark-text2">
          <span>Returns: <span className="font-semibold tabular-nums">{completionItems(data.returns)}</span></span>
          <span>Exchanges: <span className="font-semibold tabular-nums">{completionItems(data.exchanges)}</span></span>
        </div>
        <div className="overflow-x-auto custom-scrollbar">
          <ColorableTable id="ReturnCompletionSummary-2"><table aria-label="Daily completion totals" className="w-full min-w-[1080px] table-fixed text-xs">
            <colgroup><col className="w-36" /><col className="w-48" /><col className="w-48" /><col className="w-32" /><col className="w-32" /><col className="w-32" /><col className="w-48" /></colgroup>
            <thead className="bg-dark-bg2"><tr>{["Date", "Returns ($ · count)", "Exchanges ($ · count)", "Redo $", "Manual $", "Total $", "Processed by"].map((label, index) => <th key={label} scope="col" className={`whitespace-nowrap px-2 py-2.5 text-center`}><ColumnPill label={label} /></th>)}</tr></thead>
            <tbody>{data.days.map(day => <tr key={day.date} className="border-t border-dark-border/50 text-dark-text2 hover:bg-dark-bg3/50 h-10">
              <td className="whitespace-nowrap px-2 py-2 text-center">{formatReturnDate(day.date)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-center tabular-nums">{completionValue(day.returns)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-center tabular-nums">{completionValue(day.exchanges)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-center tabular-nums">{completionMoney(day.by_source.redo.total)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-center tabular-nums">{completionMoney(day.by_source.manual.total)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-center font-semibold tabular-nums text-dark-text">{completionMoney(day.total)}</td>
              <td className="truncate px-2 py-2 text-center" title={processedBy(day.people)}>{processedBy(day.people)}</td>
            </tr>)}</tbody>
          </table></ColorableTable>
          {!data.days.length && <p className="px-4 py-6 text-center text-xs text-dark-text3">No recorded completions in this date range.</p>}
        </div>
      </>}
    </section>
  );
}
