import { isRetryableError, processOutputHref, waitForPoll } from "./processTracking.ts";

export type WorkflowOutput = { report: string; result: string };
export type OutputRefreshOptions = { signal?: AbortSignal };

export type WorkflowExecution = {
  id: number;
  input: string;
  excludedRunIds: string[];
  runId?: string;
  requestId?: string;
  startedAt?: string;
  phase: "submitting" | "running" | "failed";
  error?: string;
};

export function isSuccessfulExecution(status: string): boolean {
  return ["complete", "completed"].includes(status.trim().toLowerCase());
}

export function previousRunIds(response: { run_id?: string; candidates?: { run_id: string }[] }): string[] {
  return [...new Set([response.run_id, ...(response.candidates ?? []).map(candidate => candidate.run_id)]
    .map((id) => id?.trim()).filter((id): id is string => Boolean(id)))];
}

type PublishedOutputOptions = {
  load: (options: OutputRefreshOptions) => Promise<WorkflowOutput>;
  signal: AbortSignal;
  outputLink?: string | null;
  onOutput: (output: WorkflowOutput) => void;
  wait?: typeof waitForPoll;
};

/** Process completion can precede publishing either Dashboard output column. */
export async function waitForPublishedOutput({ load, signal, outputLink, onOutput, wait = waitForPoll }: PublishedOutputOptions): Promise<WorkflowOutput> {
  const fallbackLink = processOutputHref(outputLink) ?? "";
  let output: WorkflowOutput = { report: "", result: fallbackLink };
  let lastError: unknown;

  for (let attempt = 0; attempt < 9; attempt += 1) {
    signal.throwIfAborted();
    try {
      const current = await load({ signal });
      signal.throwIfAborted();
      output = { report: current.report, result: current.result || fallbackLink };
      lastError = undefined;
      onOutput(output);
      if (current.report.trim() && current.result.trim()) return output;
    } catch (error) {
      if (signal.aborted || !isRetryableError(error)) throw error;
      lastError = error;
    }
    if (attempt < 8) await wait(2500, signal);
  }

  if (lastError) throw lastError;
  if (output.report.trim() || output.result.trim()) return output;
  throw new Error("The process completed, but its output has not been published yet. Retry to check again.");
}

export function readWorkflowOutput(rows: unknown[], sheetRow: number): WorkflowOutput {
  const row = rows.find((value, index) => {
    if (!value || typeof value !== "object") return false;
    return ("sheet_row" in value ? Number(value.sheet_row) : index + 2) === sheetRow;
  });
  if (!row || typeof row !== "object") throw new Error("This workflow's output row is unavailable.");
  if (Array.isArray(row)) return { report: String(row[8] ?? ""), result: String(row[9] ?? "") };
  const values = row as Record<string, unknown>;
  return {
    report: String(values["Output document / report"] ?? values.__col_8 ?? ""),
    result: String(values["What changed / result link"] ?? values.__col_9 ?? ""),
  };
}
