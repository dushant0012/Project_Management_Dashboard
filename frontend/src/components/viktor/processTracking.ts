import type { ProcessLogResponse, ProcessStep } from "../../lib/api";

export type ProcessLookup = {
  dashboard_row?: number;
  request_input?: string;
  run_id?: string;
  request_id?: string;
  exclude_run_ids?: string[];
  allow_ambiguous?: boolean;
};

export type TrackingIssue = { message: string; retrying: boolean };

const POLL_INTERVAL_MS = 2500;
const DELAYED_PENDING_MS = 30_000;
const MAX_FAILURES = 5;
const TERMINAL_STATUSES = new Set([
  "complete",
  "completed",
  "failed",
  "error",
  "blocked",
  "cancelled",
  "canceled",
  "needs setup",
  "needs approval",
  "needs review",
  "review required",
  "done",
  "finished",
]);

export function isTerminalExecution(status: string): boolean {
  return TERMINAL_STATUSES.has(status.trim().toLowerCase());
}

export function getErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("status" in error)) return;
  return typeof error.status === "number" ? error.status : undefined;
}

export function isRetryableError(error: unknown): boolean {
  const status = getErrorStatus(error);
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

/** Resolve on cancellation so polling can exit without an unhandled rejection. */
export function waitForPoll(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener("abort", finish, { once: true });
  });
}

type TrackingOptions = {
  lookup: ProcessLookup;
  signal: AbortSignal;
  load: (lookup: ProcessLookup, signal: AbortSignal) => Promise<ProcessLogResponse>;
  onResponse: (response: ProcessLogResponse, delayed: boolean) => void;
  onIssue: (issue: TrackingIssue | null) => void;
  wait?: typeof waitForPoll;
  now?: () => number;
};

/** One serial polling loop owns run selection, backoff and cancellation. */
export async function trackProcessLog({ lookup, signal, load, onResponse, onIssue, wait = waitForPoll, now = Date.now }: TrackingOptions): Promise<void> {
  const startedAt = now();
  let exactRunId = lookup.run_id;
  let failures = 0;

  while (!signal.aborted) {
    let delayMs = POLL_INTERVAL_MS;
    try {
      const response = await load(exactRunId ? { run_id: exactRunId } : lookup, signal);
      if (signal.aborted) return;
      failures = 0;
      onIssue(null);
      const delayed = now() - startedAt >= DELAYED_PENDING_MS;
      onResponse(response, delayed);
      const isTerminal = !response.pending && (
        isTerminalExecution(response.current_status) ||
        Boolean(response.steps?.length && response.steps.every((s) => s.completed))
      );
      if (response.ambiguous || isTerminal) return;
      if (response.run_id) exactRunId = response.run_id;
      if (response.pending && delayed) delayMs = 5000;
    } catch (error) {
      if (signal.aborted) return;
      failures += 1;
      const retrying = isRetryableError(error) && failures < MAX_FAILURES;
      onIssue({
        message: error instanceof Error ? error.message : "Unable to load this process log.",
        retrying,
      });
      if (!retrying) return;
      delayMs = Math.min(POLL_INTERVAL_MS * 2 ** (failures - 1), 20_000);
    }
    await wait(delayMs, signal);
  }
}

export type ProcessStepState = "completed" | "not-required" | "active" | "pending";

export function processStepState(step: ProcessStep, execution: ProcessLogResponse): ProcessStepState {
  if (step.completed) return "completed";
  if (step.state) return step.state;
  const reviewRequired = execution.steps.some((candidate) => candidate.number === 4 && candidate.completed);
  const passedReview = execution.steps.some((candidate) => candidate.number > 5 && candidate.completed)
    || ["complete", "completed"].includes(execution.current_status.trim().toLowerCase());
  if ((step.number === 4 || step.number === 5) && !reviewRequired && passedReview) return "not-required";
  if (step.number === 5 && reviewRequired && !isTerminalExecution(execution.current_status)) return "active";
  return "pending";
}

export function processOutputHref(value?: string | null): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    return;
  }
}
