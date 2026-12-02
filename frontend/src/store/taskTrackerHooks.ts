/**
 * Fetch hooks for the Task Tracker (§18 toolbar, §4 completion flow, §14/§15
 * management panel).
 *
 * These are named to mirror the RTK Query convention the rest of the store
 * uses (useGetTasksQuery / useUpdateTaskStatusMutation / …), but they sit on
 * top of the lightweight `taskApi` client rather than on Redux. That is a
 * deliberate choice: the task endpoints return structured 422 payloads
 * (`{ error, missing[] }`) that the UI renders as an actionable checklist, and
 * `lib/api.ts` — which the RTK slices go through — collapses error bodies into
 * a plain string. Keeping this slice on its own transport preserves those
 * payloads while still giving every component the same hook-shaped API.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ActivityEntry,
  ChecklistItem,
  Evidence,
  EvidenceContext,
  EvidenceKind,
  ExceptionsResponse,
  FilterMeta,
  Task,
  TaskDetail,
  TaskFilters,
  TaskStatus,
  WorkloadResponse,
  WorkloadRow,
} from "./taskTrackerApi";
import { TaskApiError, taskApi } from "./taskTrackerApi";

/* ── Shared primitives ──────────────────────────────────────────────────── */

interface QueryResult<T> {
  data: T | null;
  isLoading: boolean;
  error: TaskApiError | null;
  refetch: () => void;
}

/** Runs `fetcher` whenever `key` changes, and keeps the latest fetcher in a ref
 *  so a closure is never stale. Re-throws nothing — errors land in `error`.
 *
 *  `enabled: false` skips the request entirely. That matters for the
 *  manager-only endpoints: they correctly answer 403 to an employee, and firing
 *  them anyway would put a red error on every employee's console on every page
 *  load for no reason. The guard is a courtesy, never the authorisation — that
 *  stays on the server. */
function useAsync<T>(key: string, fetcher: () => Promise<T>, enabled = true): QueryResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [isLoading, setIsLoading] = useState(enabled);
  const [error, setError] = useState<TaskApiError | null>(null);
  const [nonce, setNonce] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (!enabled) {
      setIsLoading(false);
      return;
    }
    let alive = true;
    setIsLoading(true);
    setError(null);
    fetcherRef
      .current()
      .then((result) => {
        if (alive) {
          setData(result);
          setIsLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(
          err instanceof TaskApiError
            ? err
            : new TaskApiError(0, { message: err instanceof Error ? err.message : "Request failed" }),
        );
        setIsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [key, nonce, enabled]);

  const refetch = useCallback(() => setNonce((n) => n + 1), []);
  return { data, isLoading, error, refetch };
}

interface MutationResult<TArgs extends unknown[], TResult> {
  mutate: (...args: TArgs) => Promise<TResult>;
  isLoading: boolean;
  error: TaskApiError | null;
  reset: () => void;
}

function useAsyncMutation<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
): MutationResult<TArgs, TResult> {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<TaskApiError | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const mutate = useCallback(async (...args: TArgs) => {
    setIsLoading(true);
    setError(null);
    try {
      const result = await fnRef.current(...args);
      setIsLoading(false);
      return result;
    } catch (err) {
      setIsLoading(false);
      setError(
        err instanceof TaskApiError
          ? err
          : new TaskApiError(0, { message: err instanceof Error ? err.message : "Request failed" }),
      );
      throw err;
    }
  }, []);

  const reset = useCallback(() => setError(null), []);
  return { mutate, isLoading, error, reset };
}

/* ── Queries ─────────────────────────────────────────────────────────────── */

export function useGetTaskMetaQuery(enabled = true) {
  return useAsync("meta", () => taskApi.meta(), enabled);
}

export function useGetTasksQuery(filters: TaskFilters) {
  return useAsync(JSON.stringify(filters), () => taskApi.list(filters));
}

export function useGetTaskByIdQuery(id: number | null) {
  return useAsync(id == null ? "none" : `task:${id}`, () => taskApi.detail(id as number));
}

export function useGetManagementExceptionsQuery(departmentId?: number | null, enabled = true) {
  return useAsync(
    `exceptions:${departmentId ?? ""}`,
    () => taskApi.exceptions(departmentId ?? null),
    enabled,
  );
}

export function useGetWorkloadMetricsQuery(departmentId?: number | null, enabled = true) {
  return useAsync(
    `workload:${departmentId ?? ""}`,
    () => taskApi.workload(departmentId ?? null),
    enabled,
  );
}

export function useGetMyWorkloadQuery() {
  return useAsync("my-workload", () => taskApi.myWorkload());
}

export function useGetTaskHistoryQuery(id: number | null) {
  return useAsync(id == null ? "none" : `history:${id}`, () => taskApi.history(id as number));
}

export function useGetTaskTemplatesQuery(enabled = true) {
  return useAsync("templates", () => taskApi.templates(), enabled);
}

/* ── Mutations ───────────────────────────────────────────────────────────── */

export function useCreateTaskMutation() {
  return useAsyncMutation((body: Record<string, unknown>) => taskApi.create(body));
}

export function useUpdateTaskStatusMutation() {
  return useAsyncMutation((id: number, status: TaskStatus, version: number, reason?: string) =>
    taskApi.setStatus(id, status, version, reason),
  );
}

export function useBlockTaskMutation() {
  return useAsyncMutation(
    (
      id: number,
      body: {
        blocked_reason: string;
        detailed_description: string;
        escalation_owner_id: number | null;
        evidence: { kind: EvidenceKind; url: string; caption?: string }[];
        version: number;
      },
    ) => taskApi.block(id, body),
  );
}

export function useUnblockTaskMutation() {
  return useAsyncMutation((id: number, resolution_notes: string, version: number) =>
    taskApi.unblock(id, resolution_notes, version),
  );
}

export function useSubmitTaskApprovalMutation() {
  return useAsyncMutation((id: number, version: number, reason?: string) =>
    taskApi.submitForApproval(id, version, reason),
  );
}

export function useApproveTaskMutation() {
  return useAsyncMutation((id: number, version: number, reason?: string) =>
    taskApi.approve(id, version, reason),
  );
}

export function useToggleChecklistMutation() {
  return useAsyncMutation(
    (
      id: number,
      itemId: number,
      is_completed: boolean,
      evidence_id?: number | null,
    ) => taskApi.toggleChecklist(id, itemId, is_completed, evidence_id),
  );
}

export function useUploadEvidenceMutation() {
  return useAsyncMutation(
    (
      id: number,
      file: File,
      kind: "screenshot" | "video" | "document" = "screenshot",
      context: EvidenceContext = "completion",
      caption?: string,
    ) => taskApi.uploadEvidence(id, file, kind, context, caption),
  );
}

export function useDeleteEvidenceMutation() {
  return useAsyncMutation((id: number, evidenceId: number) => taskApi.deleteEvidence(id, evidenceId));
}

export function useAddEvidenceLinkMutation() {
  return useAsyncMutation(
    (
      id: number,
      body: { kind: EvidenceKind; url: string; caption?: string },
      context: EvidenceContext = "completion",
    ) => taskApi.addEvidenceLink(id, body, context),
  );
}

export function useAssignTaskMutation() {
  return useAsyncMutation(
    (
      id: number,
      body: {
        assignee_id?: number;
        escalation_owner_id?: number;
        reason?: string;
        version: number;
      },
    ) => taskApi.assign(id, body),
  );
}

export function usePatchTaskMutation() {
  return useAsyncMutation((id: number, body: Record<string, unknown>) => taskApi.patch(id, body));
}

/* ── Task detail assembly: pulls detail + history in one surface ─────────── */

export interface TaskDetailResult extends QueryResult<TaskDetail> {
  history: ActivityEntry[] | null;
  checklist: ChecklistItem[] | null;
  evidence: Evidence[] | null;
}

export function useGetTaskDetailQuery(id: number | null): TaskDetailResult {
  const detail = useGetTaskByIdQuery(id);
  const history = useGetTaskHistoryQuery(id);
  const checklist = useAsync(
    id == null ? "none" : `checklist:${id}`,
    () =>
      taskApi.detail(id as number).then((d) => (d.sections.includes("checklist") ? (d.checklist ?? []) : [])),
  );
  const evidence = useAsync(
    id == null ? "none" : `evidence:${id}`,
    () =>
      taskApi.detail(id as number).then((d) => (d.sections.includes("evidence") ? (d.evidence ?? []) : [])),
  );

  return {
    data: detail.data,
    isLoading: detail.isLoading,
    error: detail.error,
    refetch: () => {
      detail.refetch();
      history.refetch();
      checklist.refetch();
      evidence.refetch();
    },
    history: history.data,
    checklist: checklist.data,
    evidence: evidence.data,
  };
}