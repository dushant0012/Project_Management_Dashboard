import { Clock } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Check, Copy, FileText, GitCompareArrows, RefreshCw } from "lucide-react";
import ViktorProcessView from "../ViktorProcessView";
import { api, type ProcessLogResponse } from "../../lib/api";
import { isSuccessfulExecution, waitForPublishedOutput, type OutputRefreshOptions, type WorkflowExecution, type WorkflowOutput } from "./workflowExecution";

export type { WorkflowExecution, WorkflowOutput } from "./workflowExecution";

type Props = {
  dashboardRow: number;
  requestInput: string;
  execution?: WorkflowExecution;
  savedOutput: WorkflowOutput;
  renderContent: (text: string) => ReactNode;
  onComplete: (options?: OutputRefreshOptions) => Promise<WorkflowOutput>;
  onSettled?: (execution: ProcessLogResponse) => void;
};

type OutputState =
  | { phase: "idle" }
  | { phase: "loading"; output?: WorkflowOutput }
  | { phase: "ready"; output: WorkflowOutput }
  | { phase: "error"; message: string; output?: WorkflowOutput };

const actionClass = "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium text-dark-accent hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent cursor-pointer transition-colors duration-150 disabled:opacity-50";

export default function ViktorWorkflowExecution({ dashboardRow, requestInput, execution, savedOutput, renderContent, onComplete, onSettled }: Props) {
  const [outputState, setOutputState] = useState<OutputState>({ phase: "idle" });
  const completedLog = useRef<ProcessLogResponse | null>(null);
  const refreshController = useRef<AbortController | null>(null);
  const [knownStepNames, setKnownStepNames] = useState<string[]>([]);

  // Fetch the most recent process log for this row on mount to get the real
  // Column L step names — shown as pending placeholders before any new run starts.
  useEffect(() => {
    let cancelled = false;
    api.templateSheet.getProcessLog({ dashboard_row: dashboardRow, allow_ambiguous: false }).then((log) => {
      if (!cancelled && log?.steps?.length) {
        setKnownStepNames(log.steps.map((s) => s.name));
      }
    }).catch(() => { /* ignore — just won't pre-fill steps */ });
    return () => { cancelled = true; };
  }, [dashboardRow]);

  useEffect(() => {
    completedLog.current = null;
    setOutputState({ phase: "idle" });
    return () => refreshController.current?.abort();
  }, [execution?.id]);

  const refreshOutput = useCallback(async (log: ProcessLogResponse) => {
    refreshController.current?.abort();
    const controller = new AbortController();
    refreshController.current = controller;
    setOutputState({ phase: "loading" });
    let latestOutput: WorkflowOutput | undefined;
    try {
      const output = await waitForPublishedOutput({
        load: onComplete,
        signal: controller.signal,
        outputLink: log.output_link,
        onOutput: (published) => {
          latestOutput = published;
          setOutputState({ phase: "loading", output: published });
        },
      });
      if (!controller.signal.aborted) setOutputState({ phase: "ready", output });
    } catch (error) {
      if (controller.signal.aborted) return;
      setOutputState({
        phase: "error",
        message: error instanceof Error ? error.message : "Unable to load the output.",
        output: latestOutput,
      });
    }
  }, [onComplete]);

  const handleComplete = useCallback((log: ProcessLogResponse) => {
    onSettled?.(log);
    completedLog.current = log;
    void refreshOutput(log);
  }, [onSettled, refreshOutput]);

  const output = outputState.phase === "idle"
    ? (!execution ? savedOutput : (completedLog.current ? { report: completedLog.current.output_link ?? savedOutput.report, result: completedLog.current.result_notes ?? savedOutput.result } : undefined))
    : outputState.output;
  const hasOutput = Boolean(output?.report || output?.result);
  const refresh = () => {
    if (completedLog.current) void refreshOutput(completedLog.current);
  };

  let feedback: ReactNode = null;
  if (execution?.phase === "failed") {
    feedback = <div role="alert" className="flex items-start gap-2 text-xs text-dark-text2">
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{execution.error || "Unable to start this workflow."}</span>
    </div>;
  } else if (outputState.phase === "loading") {
    feedback = <div role="status" className="flex items-center gap-2 text-xs text-dark-text2">
      <Clock className="h-3.5 w-3.5 text-dark-accent motion-reduce:animate-none" />
      {hasOutput ? "Checking for the remaining output…" : "Process complete. Waiting for output…"}
    </div>;
  } else if (outputState.phase === "error") {
    feedback = <div role="alert" className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-2 text-xs text-dark-text2">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="break-words">{outputState.message}</span>
      </div>
      <button type="button" className={`${actionClass} shrink-0`} onClick={refresh}>
        <RefreshCw className="h-3 w-3" />Retry
      </button>
    </div>;
  }

  const footer = hasOutput || feedback ? <div className="space-y-3">
    {hasOutput && output && <WorkflowOutputContent output={output} renderContent={renderContent} onRefresh={outputState.phase === "ready" ? refresh : undefined} />}
    {feedback}
  </div> : null;

  return <ViktorProcessView
    dashboardRow={dashboardRow}
    requestInput={execution?.input ?? requestInput}
    runId={execution?.runId}
    requestId={execution?.requestId}
    excludeRunIds={execution?.excludedRunIds}
    started={Boolean(execution && execution.phase === "running")}
    pending={execution?.phase === "submitting"}
    defaultSteps={knownStepNames.length ? knownStepNames : undefined}
    hideOutputLink
    onComplete={handleComplete}
    footer={footer}
  />;
}

function WorkflowOutputContent({ output, renderContent, onRefresh }: {
  output: WorkflowOutput;
  renderContent: (text: string) => ReactNode;
  onRefresh?: () => void;
}) {
  return <div className="min-w-0 space-y-3">
    <div className="flex items-center gap-3">
      {/* Both blocks are titled with their own Dashboard column name —
          "Output document / report" here, "What changed / result link" below.
          Naming one of them by its column and the other by a short label made
          the pair look unrelated; the sheet is what a reader cross-checks
          against, so the sheet's words are the ones that belong here. */}
      <OutputSectionLabel icon={<FileText className="h-3.5 w-3.5" />} text="Output document / report" />
      <div className="flex shrink-0 items-center gap-1">
        {onRefresh && <button type="button" onClick={onRefresh} className={actionClass} aria-label="Refresh output" title="Refresh output"><RefreshCw className="h-3 w-3" /></button>}
        {output.report && <CopyReportButton report={output.report} />}
      </div>
    </div>
    {output.report && <div className="min-w-0 break-words text-xs leading-5 text-dark-text">{renderContent(output.report)}</div>}

    {output.result && <div className="min-w-0 space-y-2.5 border-t border-dark-border pt-4">
      {/* The same heading plate as the block above, deliberately. These are
          two fields of one record; giving the second a plain line of muted
          text made it read as a caption on the first rather than a section
          somebody might have come here specifically to find. */}
      <OutputSectionLabel icon={<GitCompareArrows className="h-3.5 w-3.5" />} text="What changed / result link" />
      <div className="min-w-0 break-words text-xs leading-5 text-dark-text">{renderContent(output.result)}</div>
    </div>}
  </div>;
}

/** A section heading inside the output panel.
 *
 *  It was a 10px pill, which is the size of a FIELD label — and these are not
 *  fields, they are the two halves of the result somebody just waited on. At
 *  that size the reader's eye ran straight past them into the text, and the
 *  second block read as a footnote to the first rather than a section of its
 *  own.
 *
 *  So it is built the way every other section plate in this app is: the icon
 *  in its own tinted square, the name in 11px bold uppercase with wide
 *  tracking, and a rule carrying across the remaining width so the heading
 *  visibly owns everything under it until the next one. Semantic tokens only —
 *  it has to hold up in both themes.
 */
function OutputSectionLabel({ icon, text }: { icon: ReactNode; text: string }) {
  return <div className="flex min-w-0 items-center gap-2">
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-accent">
      {icon}
    </span>
    <span className="truncate text-[11px] font-bold uppercase tracking-[0.12em] text-dark-text" title={text}>
      {text}
    </span>
    <span className="h-px min-w-[12px] flex-1 bg-dark-border" />
  </div>;
}


function CopyReportButton({ report }: { report: string }) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (status !== "copied") return;
    const timer = window.setTimeout(() => setStatus("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copyReport() {
    setStatus("copying");
    try {
      await navigator.clipboard.writeText(report);
      if (mounted.current) setStatus("copied");
    } catch {
      if (mounted.current) setStatus("error");
    }
  }

  return <div className="flex flex-wrap items-center justify-end gap-1.5">
    {status === "error" && <span role="status" className="text-[10px] text-dark-text2">Couldn’t copy</span>}
    <button type="button" onClick={() => void copyReport()} disabled={status === "copying"} className={actionClass} aria-label={status === "copied" ? "Report copied" : "Copy report"}>
      {status === "copied" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {status === "copied" ? "Copied" : "Copy"}
    </button>
  </div>;
}
