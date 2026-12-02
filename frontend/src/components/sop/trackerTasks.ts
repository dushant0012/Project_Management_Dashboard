import { useEffect, useRef, useState } from "react";
import { api, type SopTask } from "../../lib/api";

/* ── The Responsibility Tracker, as tasks ──────────────────────────────────
 * The SOP dashboard has two task sources, not one:
 *
 *   • `api.getSopSheet()`   — the Listings SOP sheet. This is what the
 *                             dashboard's own Overview board and its Task
 *                             picker have always read.
 *   • `api.getTdoSopSheet()`— the TDO Responsibility Tracker, which is where
 *                             every DEPARTMENT's tasks live (Customer Service,
 *                             Content, Finance, Klaviyo, Listings, …). The
 *                             department tabs render this.
 *
 * The First Overview tab could only ever offer the first of those, so a
 * Customer Service task could not be put on the canvas at all without leaving
 * the tab. This module is the second source, in the shape the drawer already
 * takes — a `SopTask` — so First Overview can bind to a task from ANY
 * department without a second board implementation.
 *
 * Nothing here knows about React tables or the tracker's UI: it is the sheet
 * → task adaptation and nothing else, which is what lets both the tracker page
 * and the SOP page use it without either owning the other.
 */

/** Where each field sits in a tracker row. Resolved from the HEADER text
 *  rather than hard-coded, because the sheet's columns move: a fixed index is
 *  wrong the first time someone inserts a column, and silently so. The
 *  fallbacks are the historical positions, used only when a header is missing
 *  entirely. */
export type TrackerColumns = {
  task: number;
  finalApproval: number;
  doers: number;
  access: number;
  videos: number;
  department: number;
  frequency: number;
  notes: number;
  priority: number;
};

const findCol = (headers: string[], match: (h: string) => boolean, fallback: number) => {
  const idx = headers.findIndex(h => h && match(h.toLowerCase()));
  return idx >= 0 ? idx : fallback;
};

export function resolveTrackerColumns(headers: string[]): TrackerColumns {
  return {
    task: findCol(headers, h => h.includes("task"), 1),
    finalApproval: findCol(headers, h => h.includes("spot") || h.includes("final approval"), 2),
    doers: findCol(headers, h => h.includes("owner") || h.includes("doers"), 3),
    access: findCol(headers, h => h.includes("access"), 4),
    videos: findCol(headers, h => h.includes("video"), 5),
    department: findCol(headers, h => h.includes("department"), 6),
    frequency: findCol(headers, h => h.includes("frequency"), 7),
    notes: findCol(headers, h => h.includes("notes"), 8),
    priority: findCol(headers, h => h.includes("priority"), 9),
  };
}

export type TrackerRow = { sheet_row: number; values: string[] };

/** One tracker row as the task drawer understands it.
 *
 *  The drawer's own content — assets, links, subtasks, the description a user
 *  typed — is stored server-side against `"<task>|<subtask>"`, so a task built
 *  here opens the SAME record the department tab's popup opens. That identity
 *  is the point: First Overview is meant to show the department popup's
 *  details, not a second copy of them. */
export function trackerRowToSopTask(row: TrackerRow, cols: TrackerColumns): SopTask {
  const at = (i: number) => (i !== -1 ? row.values[i] || "" : "");
  const task = row.values[cols.task] || `Task ${row.sheet_row}`;
  const accessReq = at(cols.access);
  const videos = at(cols.videos);
  const notes = at(cols.notes);
  const often = at(cols.frequency);

  const descriptionParts = [
    accessReq ? `Access Requirements:\n${accessReq}` : "",
    videos ? `Videos / Links:\n${videos}` : "",
    notes ? `Notes:\n${notes}` : "",
  ].filter(Boolean);

  return {
    sheet_row: row.sheet_row,
    task,
    tracker_department: at(cols.department).trim(),
    description: descriptionParts.join("\n\n") || "SOP Responsibility Task.",
    owner: at(cols.doers),
    spot_checker: at(cols.finalApproval),
    often,
    length: "",
    daily: often.toLowerCase().includes("daily"),
    priority: "medium",
    status: { owner: null, status: "open", done: false, done_at: null, done_by: null },
    subtasks: [],
  };
}

export type TrackerDepartmentGroup = { department: string; tasks: SopTask[] };

/** Every department's tasks, grouped, for a picker.
 *
 *  Fetched WITHOUT a department parameter — one call for the whole tracker
 *  rather than one per department, which is both fewer round trips and the
 *  only way to offer them all in a single list.
 *
 *  `enabled` exists so the SOP dashboard does not pay for this on every visit:
 *  the tracker is only needed once the First Overview tab is actually open. It
 *  is fetched once and then kept — flipping tabs must not re-fetch a sheet
 *  that has not changed. */
export function useTrackerTaskCatalog(enabled: boolean) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<TrackerDepartmentGroup[]>([]);
  /* One fetch per mount. A ref, not state: it must be true for the rest of
     THIS run of the effect, and a state write would not be visible until the
     next render — by which time a second fetch would already be in flight. */
  const fetched = useRef(false);

  useEffect(() => {
    if (!enabled || fetched.current) return;
    fetched.current = true;
    let cancelled = false;
    setLoading(true);
    api
      .getTdoSopSheet()
      .then(res => {
        if (cancelled) return;
        const cols = resolveTrackerColumns(res.headers ?? []);
        const byDept = new Map<string, SopTask[]>();
        for (const row of res.rows ?? []) {
          const task = trackerRowToSopTask(row, cols);
          /* A row with no task name is a spacer or a section rule in the
             sheet, not a task. Offering it would put a blank line in the
             picker that selects nothing. */
          if (!row.values[cols.task]?.trim()) continue;
          const dept = (row.values[cols.department] || "").trim() || "Unassigned";
          const list = byDept.get(dept);
          if (list) list.push(task);
          else byDept.set(dept, [task]);
        }
        setGroups(
          [...byDept.entries()]
            .map(([department, tasks]) => ({ department, tasks }))
            .sort((a, b) => a.department.localeCompare(b.department)),
        );
        setError(null);
      })
      .catch((e: any) => {
        if (cancelled) return;
        /* Kept as a message rather than thrown: the picker still has the SOP
           sheet's own tasks, so a tracker that is down degrades the list
           instead of emptying the tab. */
        setError(e?.message || "Could not load the department tracker");
        fetched.current = false;   // let a later visit try again
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { loading, error, groups };
}

/* ── How a choice is stored ───────────────────────────────────────────────
 * A bare task name cannot identify a tracker task: the same name ("Daily
 * Check") appears under several departments, and `find(t => t.task === name)`
 * would bind the canvas to whichever one happened to be first. So a tracker
 * choice carries its department.
 *
 * A value with no separator is a task from the SOP sheet — which is exactly
 * what every previously saved selection looks like, so old selections keep
 * working untouched. */
const SEP = "::";

export const encodeTaskChoice = (department: string | null, task: string) =>
  department ? `${department}${SEP}${task}` : task;

export function decodeTaskChoice(value: string): { department: string | null; task: string } {
  const at = value.indexOf(SEP);
  if (at === -1) return { department: null, task: value };
  return { department: value.slice(0, at), task: value.slice(at + SEP.length) };
}

/** Resolve a stored choice against both sources. `null` when it matches
 *  neither — a task that has since left the sheet, which the caller falls
 *  back from rather than rendering an empty canvas. */
export function findTaskChoice(
  value: string,
  sheetTasks: SopTask[],
  groups: TrackerDepartmentGroup[],
): SopTask | null {
  if (!value) return null;
  const { department, task } = decodeTaskChoice(value);
  if (!department) return sheetTasks.find(t => t.task === task) ?? null;
  return groups.find(g => g.department === department)?.tasks.find(t => t.task === task) ?? null;
}
