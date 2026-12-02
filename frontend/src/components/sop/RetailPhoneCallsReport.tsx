import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { useEffect, useRef, useState } from "react";
import { CalendarDays, Phone, RefreshCw } from "lucide-react";
import { request } from "../../lib/api";
import { ColumnPill } from "../ColumnPill";
import { SkBlock } from "../ui/SkeletonPrimitives";

type CallCounts = {
  inbound: number | null;
  outbound: number | null;
  missed: number | null;
  returned: number | null;
  unanswered_callbacks: number | null;
  missed_rate: number | null;
};
type CallDay = CallCounts & { date: string | null; date_label: string };
type CallReport = {
  title: string;
  sheet_url: string;
  period_start: string | null;
  period_end: string | null;
  period_text: string;
  period_status: "previous_week" | "older_report" | "current_period" | "unknown";
  totals: CallCounts;
  daily: CallDay[];
  has_unanswered_callbacks: boolean;
  stale: boolean;
  notes: string;
};
type Surface = "overview" | "activity";
type ReportState = { surface: Surface; report: CallReport | null; loading: boolean; error: string };

const numberFormat = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const periodLabels = {
  previous_week: "Previous week",
  older_report: "Older report",
  current_period: "Current-week data",
  unknown: "Period unavailable",
} as const;
const metrics = [
  { key: "inbound", label: "Inbound", tone: "sky" },
  { key: "outbound", label: "Outbound", tone: "indigo" },
  { key: "missed", label: "Missed", tone: "rose" },
  { key: "returned", label: "Called back", tone: "teal" },
  { key: "missed_rate", label: "Missed %", tone: "amber" },
] as const;
const formatDate = (value: string | null) => value ? dateFormat.format(new Date(`${value}T00:00:00`)) : "";
const formatValue = (value: number | null, percent = false) =>
  value === null ? "--" : `${numberFormat.format(value)}${percent ? "%" : ""}`;
const buttonClass = "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md border border-dark-border bg-dark-bg px-3 text-xs font-semibold text-dark-text2 transition-colors duration-150 hover:border-dark-border2 hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50";

export { isRetailPhoneCallsTask } from "./retailPhoneCallsTask";

function useCallReport(surface: Surface) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ReportState>({ surface, report: null, loading: true, error: "" });
  const pending = useRef<{ surface: Surface; promise: Promise<CallReport> } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ surface, report: null, loading: true, error: "" });
    // Reuse an in-flight read during React StrictMode's effect replay. All state
    // lives in this panel, so switching users/tasks cannot reuse another report.
    let promise = pending.current?.surface === surface ? pending.current.promise : null;
    if (!promise) {
      promise = request<CallReport>(`/tdo-sop/retail-phone-calls?surface=${surface}`, { timeoutMs: 25000 });
      pending.current = { surface, promise };
    }
    const current = promise;
    void current.then(report => {
      if (!cancelled) setState({ surface, report, loading: false, error: "" });
    }).catch((error: unknown) => {
      if (!cancelled) setState({ surface, report: null, loading: false,
        error: error instanceof Error ? error.message : "Could not load the weekly call report." });
    }).finally(() => {
      if (pending.current?.promise === current) pending.current = null;
    });
    return () => { cancelled = true; };
  }, [surface, attempt]);

  return { ...state, retry: () => setAttempt(value => value + 1) };
}

export default function RetailPhoneCallsReport({ surface, owner }: { surface: Surface; owner: string }) {
  const { report, loading, error, retry } = useCallReport(surface);

  if (loading) return (
    <section aria-busy="true" aria-label="Loading weekly call report" className="rounded-md border border-dark-border bg-dark-bg2 p-4">
      <span className="sr-only">Loading weekly call report</span>
      <SkBlock width="40%" height={18} />
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {metrics.map(metric => <SkBlock key={metric.key} height={76} />)}
      </div>
      {surface === "activity" && <div className="mt-4 space-y-3">{[0, 1, 2].map(row => <SkBlock key={row} height={32} />)}</div>}
    </section>
  );

  if (error || !report) return (
    <section role="alert" className="rounded-md border border-dark-border bg-dark-bg2 p-4">
      <h3 className="text-sm font-semibold text-dark-text">Weekly call report unavailable</h3>
      <p className="mt-2 text-xs leading-relaxed text-dark-text2">{error || "No weekly report has been loaded."}</p>
      <button type="button" className={`${buttonClass} mt-3`} onClick={retry}><RefreshCw size={14} />Retry</button>
    </section>
  );

  return <RetailPhoneCallsReportContent report={report} surface={surface} owner={owner} />;
}

export function RetailPhoneCallsReportContent({ report, surface, owner }: { report: CallReport; surface: Surface; owner: string }) {
  const period = report.period_start && report.period_end
    ? `${formatDate(report.period_start)} - ${formatDate(report.period_end)}`
    : report.period_text || "Dates unavailable";
  const columns = report.has_unanswered_callbacks
    ? [...metrics, { key: "unanswered_callbacks" as const, label: "Callbacks unanswered", tone: "violet" as const }]
    : metrics;

  return (
    <section aria-label="Retail Phone Calls weekly report" className="overflow-hidden rounded-md border border-dark-border bg-dark-bg2">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-dark-border bg-dark-bg3/40 p-4">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-dark-text"><Phone size={16} className="shrink-0 text-dark-accent" />Weekly call report</h3>
          <p className="mt-2 flex items-start gap-2 text-xs leading-relaxed text-dark-text2"><CalendarDays size={14} className="mt-0.5 shrink-0" />{period}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-dark-text2">{periodLabels[report.period_status]}</span>
            {owner && <span className="text-xs text-dark-text3">Owner: <span className="text-dark-text2">{owner}</span></span>}
          </div>
        </div>
      </header>

      <div className="space-y-4 p-4">
        {report.stale && <p role="status" className="rounded-md border border-dark-border bg-dark-bg3 px-3 py-2 text-xs text-dark-text2">Cached report — source unavailable.</p>}

        <dl className={`grid grid-cols-2 gap-3 sm:grid-cols-3 ${report.has_unanswered_callbacks ? "xl:grid-cols-6" : "xl:grid-cols-5"}`}>
          {columns.map(metric => (
            <div key={metric.key} className="min-w-0 rounded-md border border-dark-border bg-dark-bg px-3 py-3">
              <dt className="text-xs font-medium text-dark-text2">{metric.label}</dt>
              <dd className="mt-2 font-mono text-xl font-semibold tabular-nums text-dark-text" title={report.totals[metric.key] === null ? "Not supplied by the report" : undefined}>
                {formatValue(report.totals[metric.key], metric.key === "missed_rate")}
              </dd>
            </div>
          ))}
        </dl>

        {surface === "activity" && (
          <div className="overflow-hidden rounded-md border border-dark-border">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dark-border bg-dark-bg3/40 px-3 py-3">
              <ColumnPill label="Daily activity" tone="emerald" size="sm" />
            </div>
            {report.daily.length === 0 ? (
              <p className="p-4 text-xs leading-relaxed text-dark-text2">No daily data.</p>
            ) : (
              <div className="overflow-x-auto">
                <ColorableTable id="RetailPhoneCallsReport-1"><table className="w-full min-w-[660px] border-collapse text-center text-xs">
                  <caption className="sr-only">Retail phone calls by source reporting date. Missed percentage is missed divided by inbound calls. Blank cells are not reported.</caption>
                  <thead className="border-b border-dark-border bg-dark-bg2">
                    <tr>
                      <th scope="col" className="px-2 py-2.5"><ColumnPill label="Date" tone="slate" size="sm" /></th>
                      {columns.map(column => <th key={column.key} scope="col" className="px-2 py-2.5"><ColumnPill label={column.label} tone={column.tone} size="sm" /></th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dark-border/50">
                    {report.daily.map((day, index) => (
                      <tr key={`${day.date_label}-${index}`} className="transition-colors duration-150 hover:bg-dark-bg3/40">
                        <th scope="row" className="whitespace-nowrap px-2 py-2.5 font-semibold text-dark-text2">{day.date ? formatDate(day.date) : day.date_label}</th>
                        {columns.map(column => <td key={column.key} className="px-2 py-2 font-mono tabular-nums text-dark-text" title={day[column.key] === null ? "Not supplied by the report" : undefined}>{formatValue(day[column.key], column.key === "missed_rate")}</td>)}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t border-dark-border bg-dark-bg3/50">
                    <tr>
                      <th scope="row" className="whitespace-nowrap px-2 py-2.5 font-semibold text-dark-text">Report total</th>
                      {columns.map(column => <td key={column.key} className="px-2 py-2 font-mono font-semibold tabular-nums text-dark-text">{formatValue(report.totals[column.key], column.key === "missed_rate")}</td>)}
                    </tr>
                  </tfoot>
                </table></ColorableTable>
              </div>
            )}
          </div>
        )}
        {report.notes && <p className="whitespace-pre-wrap break-words border-t border-dark-border pt-3 text-xs leading-relaxed text-dark-text2">{report.notes}</p>}
      </div>
    </section>
  );
}
