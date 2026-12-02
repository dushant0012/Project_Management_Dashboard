/**
 * Persist Viktor workflow executions across page reloads.
 *
 * Saves per-row execution state to localStorage so:
 * - The Run button stays blocked after a reload until Viktor finishes.
 * - Reopening the workflow modal shows live status instead of a blank state.
 */

import type { WorkflowExecution } from "./workflowExecution";

const STORAGE_KEY = "viktor_executions_v1";

type PersistedExecution = Omit<WorkflowExecution, "id">;

function read(): Record<number, PersistedExecution> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function write(data: Record<number, PersistedExecution>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Storage quota exceeded or blocked — fail silently.
  }
}

/** Persist a running execution for a row. */
export function saveExecution(sheetRow: number, execution: WorkflowExecution): void {
  const store = read();
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id: _id, ...persisted } = execution;
  store[sheetRow] = persisted;
  write(store);
}

/** Remove a row's execution once it reaches a terminal state. */
export function clearExecution(sheetRow: number): void {
  const store = read();
  delete store[sheetRow];
  write(store);
}

/** Clear all rows whose status the sheet now reports as terminal. */
export function reconcileExecutions(
  terminalRows: number[],
): void {
  const store = read();
  let changed = false;
  for (const row of terminalRows) {
    if (row in store) {
      delete store[row];
      changed = true;
    }
  }
  if (changed) write(store);
}

/** Return all persisted non-terminal executions, to restore on page load. */
export function loadPersistedExecutions(): Record<number, WorkflowExecution> {
  const store = read();
  let counter = 0;
  const result: Record<number, WorkflowExecution> = {};
  for (const [key, persisted] of Object.entries(store)) {
    if (persisted.phase !== "failed") {
      result[Number(key)] = { ...persisted, id: --counter };
    }
  }
  return result;
}
