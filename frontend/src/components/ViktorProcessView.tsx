import { Clock } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Check, Copy, ExternalLink, FileText, GitCompareArrows, Minus, RefreshCw } from "lucide-react";
import { api, type ProcessLogResponse, type ProcessStep } from "../lib/api";
import { showNotification } from "./GlobalNotifications";
import {
  isTerminalExecution,
  processOutputHref,
  processStepState,
  trackProcessLog,
  type ProcessLookup,
  type TrackingIssue,
} from "./viktor/processTracking";

type Props = {
  dashboardRow: number;
  requestInput: string;
  runId?: string | null;
  requestId?: string | null;
  lookupByInputOnly?: boolean;
  excludeRunIds?: string[];
  started: boolean;
  pending?: boolean;
  defaultSteps?: string[];
  onComplete?: (execution: ProcessLogResponse) => void;
  footer?: ReactNode;
  hideOutputLink?: boolean;
};

type TrackingState = {
  lookupKey: string;
  data: ProcessLogResponse | null;
  candidates: ProcessLogResponse[];
  delayed: boolean;
  waitingMessage?: string;
  issue: TrackingIssue | null;
};

const actionClass = "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-dark-accent hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent cursor-pointer transition-colors duration-150";

export default function ViktorProcessView({ dashboardRow, requestInput, runId, requestId, lookupByInputOnly = false, excludeRunIds, started, pending = false, defaultSteps, onComplete, footer, hideOutputLink = false }: Props) {
  const lookup: ProcessLookup = runId
    ? { run_id: runId }
    : requestId
      ? { request_id: requestId, allow_ambiguous: true }
      : {
        ...(!lookupByInputOnly ? { dashboard_row: dashboardRow } : {}),
        request_input: requestInput || undefined,
        exclude_run_ids: excludeRunIds,
        allow_ambiguous: true,
      };
  // Stable lookup identity prevents new array instances or callback changes from restarting polling.
  const lookupKey = JSON.stringify(lookup);
  const [tracking, setTracking] = useState<TrackingState | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const lockedRun = useRef<{ lookupKey: string; runId: string } | null>(null);
  const notifiedRun = useRef("");
  const completeCallback = useRef(onComplete);

  useEffect(() => { completeCallback.current = onComplete; }, [onComplete]);

  useEffect(() => {
    if (!started) {
      lockedRun.current = null;
      notifiedRun.current = "";
      setTracking(null);
      return;
    }
    const controller = new AbortController();
    const initial: TrackingState = { lookupKey, data: null, candidates: [], delayed: false, issue: null };
    setTracking(initial);
    // For New Task Requests (requestId present), do not lock onto temporary run_id so polling continues via request_id
    const selectedRun = !requestId && lockedRun.current?.lookupKey === lookupKey ? lockedRun.current.runId : undefined;

    void trackProcessLog({
      lookup: selectedRun ? { run_id: selectedRun } : JSON.parse(lookupKey) as ProcessLookup,
      signal: controller.signal,
      load: (params, signal) => api.templateSheet.getProcessLog(params, { signal }),
      onIssue: (issue) => setTracking((current) => ({ ...(current ?? initial), issue })),
      onResponse: (response, delayed) => {
        if (response.ambiguous) {
          setTracking({ ...initial, candidates: response.candidates ?? [], issue: response.candidates?.length ? null : { message: response.message || "Several executions match. Refresh to load their run IDs.", retrying: false } });
          return;
        }
        if (response.pending || !response.run_id) {
          setTracking({ ...initial, delayed, waitingMessage: response.message || response.process_logs });
          return;
        }
        lockedRun.current = { lookupKey, runId: response.run_id };
        setTracking({ ...initial, data: response });
        const notificationKey = `${lookupKey}:${response.run_id}`;
        const isTerminal = isTerminalExecution(response.current_status) || Boolean(response.steps?.length && response.steps.every((s) => s.completed));
        if (isTerminal && notifiedRun.current !== notificationKey) {
          notifiedRun.current = notificationKey;
          completeCallback.current?.(response);
          const statusLower = response.current_status.trim().toLowerCase();
          const taskTitle = response.request_input ? `Task: ${response.request_input.substring(0, 50)}${response.request_input.length > 50 ? "..." : ""}` : "Viktor Process";
          if (["complete", "completed"].includes(statusLower) || (response.steps?.length > 0 && response.steps.every((s) => s.completed))) {
            showNotification("Viktor Task Completed", `${taskTitle} completed successfully.`, "success", 10000);
          } else if (["failed", "error"].includes(statusLower)) {
            showNotification("Viktor Task Failed", `${taskTitle} failed or encountered an error.`, "error", 10000);
          } else if (["needs setup", "needs approval", "review required"].includes(statusLower)) {
            showNotification("Viktor Action Required", `${taskTitle} requires setup or approval.`, "info", 10000);
          }
        }
      },
    });
    return () => controller.abort();
  }, [lookupKey, started, retryAttempt]);

  const current = started && tracking?.lookupKey === lookupKey ? tracking : null;
  const data = current?.data;
  const issue = current?.issue;
  const candidates = current?.candidates ?? [];
  const outputHref = processOutputHref(data?.output_link);
  const allStepsCompleted = Boolean(data?.steps?.length && data.steps.every((s) => s.completed));
  const terminal = Boolean(data && (isTerminalExecution(data.current_status) || allStepsCompleted));
  const retry = () => setRetryAttempt((attempt) => attempt + 1);

  // Always show all steps immediately — use real steps from data when available,
  // otherwise show defaultSteps as pending placeholders.
  const placeholderSteps: ProcessStep[] = (defaultSteps ?? []).map((name, idx) => ({
    number: idx + 1,
    name,
    completed: false,
    state: "pending" as const,
    requires_approval: false,
  }));
  const visibleSteps: ProcessStep[] = data?.steps?.length ? data.steps : placeholderSteps;

  return <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-dark-border bg-dark-bg2">
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-dark-border px-3.5 py-2.5">
      <h3 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-dark-text">Viktor Process</h3>
      {data?.run_id && <span className="max-w-[55%] truncate font-mono text-[10px] text-dark-text2" title={data.run_id}>{data.run_id}</span>}
    </div>

    <div className="min-h-0 flex-1 overflow-y-auto">
      {!started && <div role="status" className="flex items-center gap-2 px-3.5 py-3 text-xs text-dark-text2">
        {pending && <LoadingIcon />}{pending ? "Submitting…" : "Waiting to start"}
      </div>}

      {started && !data && !candidates.length && !issue && <div role="status" className="flex items-start gap-2.5 px-3.5 py-3 text-dark-text2">
        <LoadingIcon />
        <div>
          <p className="text-xs font-semibold text-dark-text">Waiting for execution details</p>
          <p className="mt-1 text-[11px] leading-4">{current?.delayed
            ? (current.waitingMessage || "Viktor has not published a matching execution yet. Tracking will continue automatically.")
            : "The request was submitted. Waiting for Viktor to start the process."}</p>
        </div>
      </div>}

      {candidates.length > 0 && <div className="flex items-start gap-2 bg-dark-bg3 px-3.5 py-3 text-dark-text2">
        <AlertCircle className="h-4 w-4 shrink-0 text-dark-accent" />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-dark-text">Choose the matching execution</p>
          <p className="mt-1 text-[11px]">Multiple runs match this request. Select its run ID.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">{candidates.map((candidate) => <button
            type="button"
            key={candidate.run_id}
            className={`${actionClass} max-w-full border border-dark-border font-mono`}
            onClick={() => { lockedRun.current = { lookupKey, runId: candidate.run_id }; retry(); }}
          ><span className="truncate" title={candidate.run_id}>{candidate.run_id}</span></button>)}</div>
        </div>
      </div>}

      {issue && <div role="alert" className="flex items-start gap-2 border-b border-dark-border bg-dark-bg3 px-3.5 py-3 text-dark-text2">
        <AlertCircle className="h-4 w-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-dark-text">{issue.retrying ? "Reconnecting to the process…" : "Process updates paused"}</p>
          <p className="mt-1 break-words text-[11px] leading-4">{issue.message}</p>
        </div>
        {!issue.retrying && <button type="button" onClick={retry} className={`${actionClass} shrink-0`}><RefreshCw className="h-3 w-3" />Retry</button>}
      </div>}

      {(data || visibleSteps.length > 0) && <div className="p-2.5">
        {data?.request_input && <div className="mb-2 rounded-md bg-dark-bg3 px-2.5 py-2">
          <div className="text-[9px] font-semibold uppercase tracking-wider text-dark-text2">Request / Input</div>
          <div className="mt-1 line-clamp-2 break-words text-[11px] leading-4 text-dark-text" title={data.request_input}>{data.request_input}</div>
        </div>}
        <ol className="space-y-1">{visibleSteps.map((step) => (
          <ProcessStepRow key={step.number} step={step} execution={data ?? { steps: visibleSteps, current_status: pending ? "Submitting" : "Pending", run_id: "", category: "", request_input: "", process_logs: "", output_link: null }} onApprove={retry} />
        ))}</ol>
        {data?.current_status && data.current_status.trim().toLowerCase() !== "waiting to start" && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-dark-border pt-2">
            <p className="text-[11px] text-dark-text2">Current status: <span className="font-semibold text-dark-text">{data.current_status}</span></p>
            {!terminal && !issue && started && <LoadingIcon />}
            {!hideOutputLink && terminal && outputHref && <a href={outputHref} target="_blank" rel="noopener noreferrer" className={actionClass}>View Output<ExternalLink className="h-3 w-3" /></a>}
          </div>
        )}

        {/* Output Document / Report & Result Notes (Column N & O) */}
        {!footer && terminal && (data?.output_link || data?.result_notes) && (
          <div className="mt-3 space-y-3 border-t border-dark-border pt-3">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-accent">
                    <FileText className="h-3.5 w-3.5" />
                  </span>
                  <span className="truncate text-[11px] font-bold uppercase tracking-[0.12em] text-dark-text">
                    OUTPUT DOCUMENT / REPORT
                  </span>
                </div>
                {data?.output_link && <CopyOutputButton content={data.output_link} />}
              </div>
              <div className="min-w-0 break-words text-xs leading-5 text-dark-text">
                {data?.output_link ? (
                  data.output_link.startsWith("http") ? (
                    <a href={data.output_link} target="_blank" rel="noopener noreferrer" className="text-dark-accent underline hover:text-indigo-400 break-all">
                      {data.output_link}
                    </a>
                  ) : (
                    data.output_link
                  )
                ) : (
                  "No separate document created."
                )}
              </div>

              {data?.result_notes && (
                <div className="min-w-0 space-y-2 border-t border-dark-border pt-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-accent">
                        <GitCompareArrows className="h-3.5 w-3.5" />
                      </span>
                      <span className="truncate text-[11px] font-bold uppercase tracking-[0.12em] text-dark-text">
                        RESULT / NOTES
                      </span>
                    </div>
                    <CopyOutputButton content={data.result_notes} />
                  </div>
                  <div className="min-w-0 break-words text-xs leading-5 text-dark-text whitespace-pre-wrap">
                    {data.result_notes.startsWith("http") ? (
                      <a href={data.result_notes} target="_blank" rel="noopener noreferrer" className="text-dark-accent underline hover:text-indigo-400 break-all inline-flex items-center gap-1">
                        {data.result_notes} <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      data.result_notes
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>}

      {footer && <div className="border-t border-dark-border px-3.5 py-3">{footer}</div>}
    </div>
  </section>;
}

function CopyOutputButton({ content }: { content: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* ignore */ }
  };
  return (
    <button type="button" onClick={() => void copy()} className={actionClass}>
      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function LoadingIcon() {
  return <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-dark-accent motion-reduce:animate-none" />;
}

function ProcessStepRow({ step, execution, onApprove }: { step: ProcessStep; execution: ProcessLogResponse; onApprove?: () => void }) {
  const state = processStepState(step, execution);
  const active = state === "active";
  const completed = state === "completed";
  // Approval is ONLY required if step.requires_approval is explicitly set by backend (Column G = TRUE)
  const awaitingApproval = active && Boolean(step.requires_approval);
  const [approving, setApproving] = useState(false);

  const handleApprove = async () => {
    if (!execution.run_id) return;
    setApproving(true);
    try {
      await api.templateSheet.approveViktorProcessLog({ run_id: execution.run_id });
      showNotification("Approval Submitted", "Approval recorded. Viktor will proceed shortly.", "success");
      onApprove?.();
    } catch (err: any) {
      showNotification("Approval Failed", err?.message || "Failed to submit approval", "error");
    } finally {
      setApproving(false);
    }
  };

  return <li className={`flex items-start gap-2.5 rounded-lg px-2.5 py-1.5 transition-all duration-200 ${awaitingApproval ? "border border-amber-500/40 bg-amber-500/10" : active ? "border border-dark-accent/40 bg-dark-accent/5" : ""}`}>
    <span aria-hidden="true" className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${completed ? "bg-dark-accent text-dark-bg" : awaitingApproval ? "bg-amber-500 text-slate-900" : active ? "border-2 border-dark-accent text-dark-accent" : "border border-dark-border2 text-dark-text2"}`}>
      {completed ? <Check className="h-2.5 w-2.5 stroke-[3]" /> : awaitingApproval ? <AlertCircle className="h-2.5 w-2.5" /> : active ? <Clock className="h-2.5 w-2.5" /> : state === "not-required" ? <Minus className="h-2.5 w-2.5" /> : <span className="text-[9px] font-semibold">{step.number}</span>}
    </span>
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <span className={`text-[11px] font-semibold ${completed ? "text-dark-text" : active ? "text-dark-text font-bold" : "text-dark-text2"}`}>{step.name}</span>
        <span className={`text-[10px] font-medium ${completed ? "text-dark-text2" : awaitingApproval ? "text-amber-400 font-semibold" : active ? "text-dark-accent" : "text-dark-text2"}`}>
          {completed ? "Complete" : awaitingApproval ? "Awaiting approval" : active ? "In progress" : state === "not-required" ? "Not required" : "Pending"}
        </span>
      </div>
      {awaitingApproval && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[10px] font-medium text-amber-400">Human approval is required before Viktor continues.</p>
          <button
            type="button"
            disabled={approving}
            onClick={handleApprove}
            className="inline-flex items-center gap-1 rounded bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-50 cursor-pointer transition-colors shadow-sm"
           aria-busy={approving}>
            {<Check className="h-3 w-3 stroke-[3]" />}
            {approving ? "Approving..." : "Approve & Proceed"}
          {approving && <span className="sr-only">Working…</span>}</button>
        </div>
      )}
    </div>
  </li>;
}
