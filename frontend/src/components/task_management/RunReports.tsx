import { useGetRunReportsInfiniteQuery } from "../../store/taskManagementApi";
import { ExternalLink, FileText } from "lucide-react";
import { type WorkCounts } from "./model";
import { StatusPill } from "./ui";
import { COMPLETION_PENDING_STATUS } from "../designer/pipelineShared";

export function WorkCountsSummary({ counts }: { counts?: WorkCounts | null }) {
  if (!counts) return null;
  return <div className="tm-mstats flex-wrap" aria-label="Work completion">
    <span><b>{counts.steps_done}/{counts.steps_total}</b> subtasks complete</span>
    <span><b>{counts.checklist_done}/{counts.checklist_total}</b> rules complete</span>
  </div>;
}

const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString() : "—";

export default function RunReports({ botId, taskId, onOpenTask }: {
  botId?: string; taskId?: number; onOpenTask?: (id: number) => void;
}) {
  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useGetRunReportsInfiniteQuery({ botId, taskId }, {
      pollingInterval: 20_000, skipPollingIfUnfocused: true, refetchOnFocus: true,
    });
  const reports = [...new Map((data?.pages.flatMap((page) => page.reports) ?? []).map((report) => [report.id, report])).values()];
  if (isLoading) return <div className="tm-empty" aria-busy="true">Loading reports…</div>;
  if (isError) return <div className="tm-empty" role="alert">Couldn't load reports. <button className="tm-link" onClick={() => void refetch()}>Try again</button></div>;
  return <div className="flex flex-col gap-4">
    {!reports.length && <div className="tm-empty">No final reports yet. Reports appear when the bot finishes a run.</div>}
    {reports.map((report) => <article key={report.id} className="rounded-lg border border-dark-border p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <FileText size={16} aria-hidden />
        {onOpenTask ? <button className="tm-link text-left font-medium" onClick={() => onOpenTask(report.task_id)}>{report.task_title}</button>
          : <b>{report.bot_name}</b>}
        <span className={report.state === "failed" ? "tm-fielderr" : "tm-muted"}>{report.state === "succeeded" ? "Work finished" : "Failed"}</span>
        {report.task_status && <><span className="tm-muted text-xs">Task:</span><StatusPill level={report.task_status === "In review" ? COMPLETION_PENDING_STATUS : report.task_status} /></>}
      </div>
      {report.summary && <p className="mb-3 whitespace-pre-wrap break-words text-xs">{report.summary}</p>}
      <WorkCountsSummary counts={report.counts} />
      {!report.counts && <p className="tm-muted text-xs">Completion counts were not recorded for this earlier run.</p>}
      {report.unfinished.length > 0 && <details className="mt-3 text-xs"><summary className="cursor-pointer">Unfinished work ({report.counts
        ? report.counts.steps_total - report.counts.steps_done + report.counts.checklist_total - report.counts.checklist_done : report.unfinished.length})</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">{report.unfinished.map((item, index) => <li key={index} className="break-words">{item.text}</li>)}</ul>
        {report.unfinished_truncated && <p className="tm-muted mt-2 text-xs">First 50 items shown. Open the task for the full work list.</p>}
      </details>}
      {report.results.length > 0 && <div className="mt-3 flex flex-col gap-2">
        {report.results.filter((result) => /^https?:\/\//i.test(result.url)).map((result, index) =>
          <a key={`${result.url}-${index}`} href={result.url} target="_blank" rel="noreferrer" className="tm-link inline-flex items-center gap-2 break-all text-xs"><ExternalLink size={13} aria-hidden />{result.name}</a>)}
      </div>}
      <div className="tm-muted mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <span>Started {dateLabel(report.started_at)}</span><span>Finished {dateLabel(report.finished_at)}</span>
        {report.elapsed_seconds != null && <span>Elapsed {Math.floor(report.elapsed_seconds / 60)}m {report.elapsed_seconds % 60}s</span>}
      </div>
    </article>)}
    {hasNextPage && <button className="tm-btn ghost self-start" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
      {isFetchingNextPage ? "Loading…" : "Load more reports"}</button>}
  </div>;
}
