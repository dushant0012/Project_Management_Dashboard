/**
 * RTK Query slice for the Task Management page.
 *
 * Reads: one light board query (polled while the tab is visible; the server
 * answers 304 when nothing changed, so an idle board costs almost nothing) and
 * one detail query per opened task. Writes update the screen at once, then the
 * server's answer replaces the local copy; a failed write puts it back.
 */
import { current } from "@reduxjs/toolkit";
import { createApi, fetchBaseQuery, type BaseQueryFn, type FetchArgs, type FetchBaseQueryError } from "@reduxjs/toolkit/query/react";
import { request } from "../lib/api";
import {
  applyOpsLocally, applyPatchToTask, countSteps,
  type ActivityEntry, type ActivityPage, type Approval, type Assets, type BoardList, type BoardResponse, type BoardStatus,
  type BoardTask, type ChecklistItem, type Op, type Step, type TaskDetail, type TaskPatch,
  type BotDetailsResponse, type RunReportsPage, type UsedToolsResponse, type BoardPriority, type PriorityBase,
} from "../components/task_management/model";

export type WorkReportIn = { report_date: string; work_done: string; quantity?: number | null; proof_url?: string | null; blockers?: string | null };
export type WorkReport = WorkReportIn & { id: number; item_id: number; actor_id: number | null; actor_name: string; created_at: string | null; mine: boolean };

const rawBaseQuery = fetchBaseQuery({
  baseUrl: "/api",
  prepareHeaders: (headers) => {
    const token = localStorage.getItem("tdo_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  },
});

/** Answers a request in place of the server. Task Template plugs its demo data in here, so the
 *  same page and components run on it; null (the default) means the real API. */
export type TaskDataSource = (args: FetchArgs) => Promise<{ data: unknown } | { error: FetchBaseQueryError }>;
let dataSource: TaskDataSource | null = null;
export const setTaskDataSource = (source: TaskDataSource | null) => { dataSource = source; };

/** A Task Management call made outside the RTK cache (e.g. a pop-up tab's own load and save).
 *  It goes through the same data source, so on the Task Template it never reaches the real tasks. */
export async function taskRequest<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  if (!dataSource) return request<T>(`/${url}`, body === undefined ? { method } : { method, body: JSON.stringify(body) });
  const result = await dataSource({ url, method, body });
  if ("error" in result) throw new Error(errorMessage(result.error));
  return result.data as T;
}

const baseQuery: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> = async (args, api, extra) => {
  if (dataSource) return dataSource(typeof args === "string" ? { url: args } : args);
  const result = await rawBaseQuery(args, api, extra);
  if (result.error?.status === 401 && !window.location.pathname.includes("/login")) {
    localStorage.removeItem("tdo_token");
    localStorage.removeItem("tdo_user");
    window.location.href = "/login";
  }
  return result;
};

/** The server's own words when it has them ("You do not have permission…"). */
export function errorMessage(error: unknown, fallback = "Couldn't save. Please try again."): string {
  const data = (error as { data?: { detail?: unknown } } | undefined)?.data;
  const detail = data?.detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail) && typeof detail[0]?.msg === "string") return detail[0].msg;
  return fallback;
}

type OpsResponse = {
  task: BoardTask;
  steps: Step[] | null;
  checklist: ChecklistItem[] | null;
  tags: string[] | null;
  files: Assets | null;
  approvals: Record<string, Approval> | null;
  events: ActivityEntry[];
};

export type DuplicateOptions = {
  attachments: boolean; assignees: boolean; checklists: boolean; keep_checked: boolean; comments: boolean; subtasks: boolean; description: boolean;
  tags: boolean; due_date: boolean; dates: boolean; priority: boolean; status: boolean; details: boolean; activity: boolean;
};
export type NewTask = { connectionKey: string; label: string; board_list: string; style?: string; status?: string; priority?: string; assigned_user?: string; due_date?: string; note?: string; status_id?: string };

const withEvents = (activity: ActivityEntry[], events: ActivityEntry[]) => {
  const fresh = events.filter((event) => !activity.some((entry) => entry.id === event.id));
  const updated = activity.map((entry) => events.find((event) => event.id === entry.id) ?? entry);
  return [...fresh.reverse(), ...updated];
};

export const taskManagementApi = createApi({
  reducerPath: "taskManagementApi",
  baseQuery,
  tagTypes: ["Board", "Task", "Activity", "Reports"],
  endpoints: (build) => ({
    getBotDetails: build.query<BotDetailsResponse, string>({
      query: (id) => `/task-management/bots/${encodeURIComponent(id)}`,
      providesTags: ["Board"],
    }),
    getUsedTools: build.query<UsedToolsResponse, { botId?: string; taskId?: number }>({
      query: ({ botId, taskId }) => ({ url: "/task-management/tools-used", params: { bot_id: botId, task_id: taskId } }),
      providesTags: ["Activity"],
    }),
    getRunReports: build.infiniteQuery<RunReportsPage, { botId?: string; taskId?: number }, string | null>({
      infiniteQueryOptions: { initialPageParam: null, getNextPageParam: (page) => page.next_cursor },
      query: ({ queryArg, pageParam }) => ({ url: "/task-management/reports",
        params: { bot_id: queryArg.botId, task_id: queryArg.taskId, ...(pageParam ? { cursor: pageParam } : {}) } }),
      providesTags: ["Reports"],
    }),
    // The one board everybody shares, whichever Drive connections they can open.
    getBoardConnection: build.query<{ connection_key: string }, void>({
      query: () => ({ url: "/task-management/connection" }),
    }),

    getBoard: build.query<BoardResponse, string>({
      query: (connectionKey) => ({ url: "/task-management/board", params: { connectionKey } }),
      providesTags: ["Board"],
    }),

    getTask: build.query<TaskDetail, number>({
      query: (id) => `/task-management/tasks/${id}`,
      providesTags: (_result, _error, id) => [{ type: "Task", id }],
      keepUnusedDataFor: 300,
    }),

    getActivity: build.infiniteQuery<ActivityPage, { connectionKey: string; listId?: string; spaceId?: string }, string | null>({
      infiniteQueryOptions: {
        initialPageParam: null,
        getNextPageParam: (lastPage) => lastPage.next_before,
      },
      query: ({ queryArg, pageParam }) => ({
        url: "/task-management/activity",
        params: { ...queryArg, ...(pageParam ? { before: pageParam } : {}) },
      }),
      providesTags: ["Activity"],
    }),

    patchTask: build.mutation<{ task: BoardTask; events: ActivityEntry[] }, { connectionKey: string; id: number; patch: TaskPatch }>({
      query: ({ id, patch }) => ({ url: `/task-management/tasks/${id}`, method: "PATCH", body: patch }),
      // Status, priority and style changes are logged by the pipeline itself;
      // re-read the task so that history line appears in its activity.
      invalidatesTags: (_result, error, { id, patch }) =>
        !error && ("status" in patch || "priority" in patch || "style" in patch) ? [{ type: "Task", id }, "Activity", "Reports"] : ["Activity"],
      async onQueryStarted({ connectionKey, id, patch }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const index = draft.tasks.findIndex((task) => task.id === id);
          if (index >= 0) draft.tasks[index] = applyPatchToTask(draft.tasks[index], patch);
        }));
        const detail = dispatch(taskManagementApi.util.updateQueryData("getTask", id, (draft) => {
          draft.task = applyPatchToTask(draft.task, patch);
        }));
        try {
          const { data } = await queryFulfilled;
          dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
            const index = draft.tasks.findIndex((task) => task.id === id);
            if (index >= 0) draft.tasks[index] = data.task;
          }));
          dispatch(taskManagementApi.util.updateQueryData("getTask", id, (draft) => {
            draft.task = data.task;
            draft.activity = withEvents(draft.activity, data.events);
          }));
        } catch {
          board.undo();
          detail.undo();
        }
      },
    }),

    applyOps: build.mutation<OpsResponse, { connectionKey: string; id: number; ops: Op[] }>({
      query: ({ id, ops }) => ({ url: `/task-management/tasks/${id}/ops`, method: "POST", body: { ops } }),
      invalidatesTags: ["Activity"],
      async onQueryStarted({ connectionKey, id, ops }, { dispatch, queryFulfilled }) {
        let localSteps: Step[] | null = null;
        let localTags: string[] | null = null;
        const detail = dispatch(taskManagementApi.util.updateQueryData("getTask", id, (draft) => {
          const plain = current(draft); // structuredClone cannot copy an Immer draft
          const next = applyOpsLocally({
            steps: plain.steps, checklist: plain.checklist, tags: plain.task.tags, files: plain.files, approvals: plain.approvals,
          }, ops);
          draft.steps = next.steps;
          draft.checklist = next.checklist;
          draft.files = next.files;
          draft.approvals = next.approvals;
          draft.task.tags = next.tags;
          localSteps = next.steps;
          localTags = next.tags;
        }));
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const task = draft.tasks.find((row) => row.id === id);
          if (!task) return;
          if (localTags) task.tags = localTags;
          if (localSteps) {
            const counts = countSteps(localSteps);
            task.steps_total = counts.total;
            task.steps_done = counts.done;
          }
        }));
        try {
          const { data } = await queryFulfilled;
          dispatch(taskManagementApi.util.updateQueryData("getTask", id, (draft) => {
            draft.task = data.task;
            if (data.steps) draft.steps = data.steps;
            if (data.checklist) draft.checklist = data.checklist;
            if (data.files) draft.files = data.files;
            if (data.approvals) draft.approvals = data.approvals;
            draft.activity = withEvents(draft.activity, data.events);
          }));
          dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
            const index = draft.tasks.findIndex((row) => row.id === id);
            if (index >= 0) draft.tasks[index] = data.task;
          }));
        } catch {
          detail.undo();
          board.undo();
        }
      },
    }),

    createTask: build.mutation<{ id: number; sheet_synced?: boolean; sheet_error?: string }, NewTask>({
      query: ({ connectionKey, label, board_list, style, status, priority, assigned_user, due_date, note, status_id }) => ({
        url: status_id ? "/task-management/tasks" : "/v1/designer/pipeline/items",
        method: "POST",
        body: {
          connectionKey, label, board_list, priority: priority ?? "", assignedUser: assigned_user, dueDate: due_date, note: note || undefined,
          status: status ?? "Not Started", status_id, ...(style ? { style } : {}),
        },
      }),
      invalidatesTags: ["Board", "Activity"],
      // Show the card immediately; the save response supplies its real ID before the board refetch.
      async onQueryStarted({ connectionKey, label, board_list, style, status, priority, assigned_user, due_date, note, status_id }, { dispatch, queryFulfilled }) {
        const temporaryId = -Date.now();
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          draft.tasks.unshift({
            id: temporaryId, image_label: label, board_list, status_id: status_id ?? null, manual_status: status ?? "Not Started", status: "in_progress",
            priority: priority ?? "", assigned_user: assigned_user ?? null, start_date: null, end_date: null, due_date: due_date ?? null, style: style ?? null, content_type: null,
            note: note ?? null, progress: 0, steps: [], steps_total: 0, steps_done: 0, stage_rejected: false, tags: [], sort_key: -1e12, created_at: null, updated_at: null,
          });
        }));
        try {
          const { data } = await queryFulfilled;
          dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, draft => {
            const created = draft.tasks.find(task => task.id === temporaryId);
            if (created) created.id = data.id;
          }));
        } catch { board.undo(); }
      },
    }),

    duplicateTask: build.mutation<{ id: number }, { id: number; label: string; board_list: string; options: DuplicateOptions }>({
      query: ({ id, label, board_list, options }) => ({ url: `/task-management/tasks/${id}/duplicate`, method: "POST", body: { label, board_list, options } }),
      invalidatesTags: ["Board", "Activity"],
    }),

    deleteTask: build.mutation<{ ok: boolean }, { connectionKey: string; id: number }>({
      query: ({ id }) => ({ url: `/task-management/tasks/${id}`, method: "DELETE" }),
      invalidatesTags: ["Activity"],
      async onQueryStarted({ connectionKey, id }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          draft.tasks = draft.tasks.filter((task) => task.id !== id);
        }));
        try {
          await queryFulfilled;
        } catch {
          board.undo();
        }
      },
    }),

    addComment: build.mutation<ActivityEntry, { id: number; body: string; step_id?: string; author: string }>({
      query: ({ id, body, step_id }) => ({ url: `/task-management/tasks/${id}/comments`, method: "POST", body: { body, step_id: step_id ?? "" } }),
      invalidatesTags: ["Activity"],
      async onQueryStarted({ id, body, step_id, author }, { dispatch, queryFulfilled }) {
        const temp = `tmp-${Date.now()}`;
        const detail = dispatch(taskManagementApi.util.updateQueryData("getTask", id, (draft) => {
          draft.activity.unshift({ id: temp, kind: "comment", body, actor: author, step_id: step_id ?? "",
            created_at: new Date().toISOString(), edited_at: null, can_edit: false });
        }));
        try {
          const { data } = await queryFulfilled;
          dispatch(taskManagementApi.util.updateQueryData("getTask", id, (draft) => {
            draft.activity = draft.activity.map((entry) => (entry.id === temp ? data : entry));
          }));
        } catch {
          detail.undo();
        }
      },
    }),

    editComment: build.mutation<ActivityEntry, { taskId: number; commentId: string; body: string }>({
      query: ({ commentId, body }) => ({ url: `/task-management/comments/${commentId.replace(/^a/, "")}`, method: "PATCH", body: { body } }),
      async onQueryStarted({ taskId, commentId, body }, { dispatch, queryFulfilled }) {
        const detail = dispatch(taskManagementApi.util.updateQueryData("getTask", taskId, (draft) => {
          const entry = draft.activity.find((a) => a.id === commentId);
          if (entry) entry.body = body;
        }));
        try {
          const { data } = await queryFulfilled;
          dispatch(taskManagementApi.util.updateQueryData("getTask", taskId, (draft) => {
            draft.activity = draft.activity.map((entry) => (entry.id === commentId ? data : entry));
          }));
        } catch {
          detail.undo();
        }
      },
    }),

    deleteComment: build.mutation<{ ok: boolean }, { taskId: number; commentId: string }>({
      query: ({ commentId }) => ({ url: `/task-management/comments/${commentId.replace(/^a/, "")}`, method: "DELETE" }),
      invalidatesTags: ["Activity"],
      async onQueryStarted({ taskId, commentId }, { dispatch, queryFulfilled }) {
        const detail = dispatch(taskManagementApi.util.updateQueryData("getTask", taskId, (draft) => {
          draft.activity = draft.activity.filter((entry) => entry.id !== commentId);
        }));
        try {
          await queryFulfilled;
        } catch {
          detail.undo();
        }
      },
    }),

    saveLists: build.mutation<BoardList[], { connectionKey: string; lists: BoardList[] }>({
      // The endpoint replaces every list at once and takes a bare array.
      query: ({ lists }) => ({ url: "/task-management/lists", method: "POST", body: lists.map(({ id, title, color, space_id, folder_id, is_group }) => ({ id, title, color, space_id, folder_id, is_group })) }),
      invalidatesTags: ["Board"],
      async onQueryStarted({ connectionKey, lists }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          // A new board starts with no columns (the server saves the same); without this the
          // default five columns flash until the board is read again.
          const own = (draft.board_statuses ??= {});
          for (const list of lists) if (!list.is_group && !draft.lists.some((old) => old.id === list.id)) own[list.id] ??= [];
          draft.lists = lists.map((list, position) => ({ ...list, position }));
        }));
        try {
          await queryFulfilled;
        } catch {
          board.undo();
        }
      },
    }),

    renameList: build.mutation<{ ok: boolean }, { connectionKey: string; oldTitle: string; newTitle: string }>({
      query: ({ oldTitle, newTitle }) => ({ url: "/task-management/lists/rename", method: "PUT", body: { oldTitle, newTitle } }),
      invalidatesTags: ["Board", "Activity"],
      async onQueryStarted({ connectionKey, oldTitle, newTitle }, { dispatch, queryFulfilled }) {
        const same = (value: string | null) => (value || "").trim().toLowerCase() === oldTitle.trim().toLowerCase();
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          draft.lists.forEach((list) => { if (same(list.title)) list.title = newTitle; });
          draft.tasks.forEach((task) => { if (same(task.board_list)) task.board_list = newTitle; });
        }));
        try {
          await queryFulfilled;
        } catch {
          board.undo();
        }
      },
    }),

    deleteList: build.mutation<{ ok: boolean }, { connectionKey: string; list: BoardList }>({
      query: ({ list }) => ({ url: `/task-management/lists/${encodeURIComponent(list.id)}`, method: "DELETE" }),
      invalidatesTags: ["Board", "Activity"],
      async onQueryStarted({ connectionKey, list }, { dispatch, queryFulfilled }) {
        const title = list.title.trim().toLowerCase();
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          draft.lists = draft.lists.filter((item) => item.id !== list.id);
          draft.tasks.forEach((task) => { if ((task.board_list || "").trim().toLowerCase() === title) task.board_list = "TODO"; });
        }));
        try {
          await queryFulfilled;
        } catch {
          board.undo();
        }
      },
    }),

    // ---- card order on the board
    setTaskPosition: build.mutation<unknown, { connectionKey: string; id: number; position: number }>({
      query: ({ id, position }) => ({ url: `/task-management/tasks/${id}/position`, method: "PUT", body: { position } }),
      async onQueryStarted({ connectionKey, id, position }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const task = draft.tasks.find((item) => item.id === id);
          if (task) task.sort_key = position;
          draft.tasks.sort((a, b) => (a.sort_key ?? -a.id) - (b.sort_key ?? -b.id) || b.id - a.id);
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),

    /** A board's own columns; [] = no columns yet, null = back to the default columns. */
    setBoardStatuses: build.mutation<unknown, { connectionKey: string; listId: string; statuses: BoardStatus[] | null }>({
      query: ({ listId, statuses }) => ({ url: `/task-management/lists/${encodeURIComponent(listId)}/statuses`, method: "PUT", body: { statuses: statuses ?? [], defaults: statuses === null } }),
      invalidatesTags: ["Board"],
      // An added, recoloured or deleted column shows at once.
      async onQueryStarted({ connectionKey, listId, statuses }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const own = (draft.board_statuses ??= {});
          if (statuses) own[listId] = statuses; else delete own[listId];
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),
    setTaskBoardStatus: build.mutation<{ task: BoardTask }, { connectionKey: string; id: number; status_id: string; status: string }>({
      query: ({ id, status_id, status }) => ({ url: `/task-management/tasks/${id}/board-status`, method: "PUT", body: { status_id, status } }),
      invalidatesTags: (_result, _error, { id }) => [{ type: "Task", id }, "Activity"],
      async onQueryStarted({ connectionKey, id, status_id, status }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const task = draft.tasks.find((item) => item.id === id);
          if (task) { task.status_id = status_id; task.manual_status = status; }
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),

    // ---- a board's own priorities (name, colour, icon over the four real levels)
    setBoardPriorities: build.mutation<unknown, { connectionKey: string; listId: string; priorities: BoardPriority[] }>({
      query: ({ listId, priorities }) => ({ url: `/task-management/lists/${encodeURIComponent(listId)}/priorities`, method: "PUT", body: { priorities } }),
      invalidatesTags: ["Board"],
    }),
    setTaskBoardPriority: build.mutation<{ task: BoardTask }, { connectionKey: string; id: number; priority_id: string; priority: PriorityBase | "" }>({
      query: ({ id, priority_id, priority }) => ({ url: `/task-management/tasks/${id}/board-priority`, method: "PUT", body: { priority_id, priority } }),
      invalidatesTags: (_result, _error, { id }) => [{ type: "Task", id }, "Activity"],
      async onQueryStarted({ connectionKey, id, priority_id, priority }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const task = draft.tasks.find((item) => item.id === id);
          if (task) { task.priority_id = priority_id; task.priority = priority; }
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),

    // ---- Report tab: what people did on a task, per day
    getWorkReports: build.query<{ reports: WorkReport[]; can_manage: boolean }, number>({
      query: (id) => `/task-management/tasks/${id}/work-reports`,
      providesTags: (_result, _error, id) => [{ type: "Reports", id: `work-${id}` }],
    }),
    addWorkReport: build.mutation<WorkReport, { id: number; report: WorkReportIn }>({
      query: ({ id, report }) => ({ url: `/task-management/tasks/${id}/work-reports`, method: "POST", body: report }),
      invalidatesTags: (_result, _error, { id }) => [{ type: "Reports", id: `work-${id}` }, "Activity"],
    }),
    deleteWorkReport: build.mutation<unknown, { id: number; reportId: number }>({
      query: ({ reportId }) => ({ url: `/task-management/work-reports/${reportId}`, method: "DELETE" }),
      invalidatesTags: (_result, _error, { id }) => [{ type: "Reports", id: `work-${id}` }],
    }),

    // ---- Spaces (left panel) and status column names
    createSpace: build.mutation<{ id: string }, { connectionKey: string; title: string; color?: string }>({
      query: ({ title, color }) => ({ url: "/task-management/spaces", method: "POST", body: { title, color } }),
      invalidatesTags: ["Board"],
    }),
    updateSpace: build.mutation<unknown, { connectionKey: string; id: string; title?: string; color?: string }>({
      query: ({ id, title, color }) => ({ url: `/task-management/spaces/${encodeURIComponent(id)}`, method: "PATCH", body: { title, color } }),
      invalidatesTags: ["Board"],
      async onQueryStarted({ connectionKey, id, title, color }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const space = draft.spaces?.find((item) => item.id === id);
          if (space && title) space.title = title;
          if (space && color) space.color = color;
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),
    deleteSpace: build.mutation<unknown, { connectionKey: string; id: string }>({
      query: ({ id }) => ({ url: `/task-management/spaces/${encodeURIComponent(id)}`, method: "DELETE" }),
      invalidatesTags: ["Board"],
    }),
    setListLook: build.mutation<unknown, { connectionKey: string; id: string; icon: string | null; color: string | null }>({
      query: ({ id, icon, color }) => ({ url: `/task-management/lists/${encodeURIComponent(id)}/look`, method: "PUT", body: { icon, color } }),
      invalidatesTags: ["Board"],
      async onQueryStarted({ connectionKey, id, icon, color }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const list = draft.lists.find((l) => l.id === id);
          if (list) { list.icon = icon; list.icon_color = color; }
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),

    moveListToSpace: build.mutation<unknown, { connectionKey: string; listId: string; spaceId: string | null; folderId?: string | null }>({
      query: ({ listId, spaceId, folderId }) => ({ url: `/task-management/lists/${encodeURIComponent(listId)}/space`, method: "PUT", body: { space_id: spaceId, folder_id: folderId ?? null } }),
      invalidatesTags: ["Board"],
      async onQueryStarted({ connectionKey, listId, spaceId, folderId }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const list = draft.lists.find((item) => item.id === listId);
          if (list) { list.space_id = spaceId; list.folder_id = spaceId ? folderId ?? null : null; }
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),
    createFolder: build.mutation<{ id: string }, { connectionKey: string; spaceId: string; title: string }>({
      query: ({ spaceId, title }) => ({ url: "/task-management/folders", method: "POST", body: { space_id: spaceId, title } }),
      invalidatesTags: ["Board"],
    }),
    renameFolder: build.mutation<unknown, { connectionKey: string; id: string; title: string }>({
      query: ({ id, title }) => ({ url: `/task-management/folders/${encodeURIComponent(id)}`, method: "PATCH", body: { title } }),
      invalidatesTags: ["Board"],
      async onQueryStarted({ connectionKey, id, title }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const folder = draft.folders?.find((item) => item.id === id);
          if (folder) folder.title = title;
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),
    deleteFolder: build.mutation<unknown, { connectionKey: string; id: string }>({
      query: ({ id }) => ({ url: `/task-management/folders/${encodeURIComponent(id)}`, method: "DELETE" }),
      invalidatesTags: ["Board"],
    }),
    setStatusLabel: build.mutation<unknown, { connectionKey: string; scope: string; status: string; label: string }>({
      query: ({ scope, status, label }) => ({ url: "/task-management/status-labels", method: "PUT", body: { scope, status, label } }),
      invalidatesTags: ["Board"],
      async onQueryStarted({ connectionKey, scope, status, label }, { dispatch, queryFulfilled }) {
        const board = dispatch(taskManagementApi.util.updateQueryData("getBoard", connectionKey, (draft) => {
          const labels = { ...(draft.status_labels?.[scope] ?? {}) };
          if (label.trim()) labels[status] = label.trim(); else delete labels[status];
          draft.status_labels = { ...(draft.status_labels ?? {}), [scope]: labels };
        }));
        try { await queryFulfilled; } catch { board.undo(); }
      },
    }),
  }),
});

export const {
  useGetBotDetailsQuery,
  useGetUsedToolsQuery,
  useGetRunReportsInfiniteQuery,
  useGetBoardQuery,
  useGetTaskQuery,
  useLazyGetTaskQuery,
  useGetActivityInfiniteQuery,
  usePatchTaskMutation,
  useApplyOpsMutation,
  useCreateTaskMutation,
  useDuplicateTaskMutation,
  useSetListLookMutation,
  useSetBoardStatusesMutation,
  useSetTaskBoardStatusMutation,
  useSetBoardPrioritiesMutation,
  useSetTaskBoardPriorityMutation,
  useGetWorkReportsQuery,
  useAddWorkReportMutation,
  useDeleteWorkReportMutation,
  useGetBoardConnectionQuery,
  useDeleteTaskMutation,
  useAddCommentMutation,
  useEditCommentMutation,
  useDeleteCommentMutation,
  useSaveListsMutation,
  useRenameListMutation,
  useDeleteListMutation,
  useCreateSpaceMutation,
  useUpdateSpaceMutation,
  useDeleteSpaceMutation,
  useMoveListToSpaceMutation,
  useSetStatusLabelMutation,
  useSetTaskPositionMutation,
  useCreateFolderMutation,
  useRenameFolderMutation,
  useDeleteFolderMutation,
  usePrefetch,
} = taskManagementApi;
