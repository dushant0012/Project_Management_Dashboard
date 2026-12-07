/** Data hooks for every v2 page. One API for all pages: /api/v2/pages/{page}. */
import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import type { PageData, PageLook, RowMeta, SeriesData, Workspace } from "../types";

const baseQuery = fetchBaseQuery({
  baseUrl: "/api/v2",
  prepareHeaders: (headers) => {
    const token = localStorage.getItem("tdo_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  },
});

interface RangeArgs {
  page: string;
  start?: string;
  end?: string;
  /** Fill missing numbers with made-up ones (design/testing only, nothing saved). */
  sample?: boolean;
  /** Search, filters, sort and paging for server-side pages. */
  params?: Record<string, string | number | boolean | undefined>;
}

export const v2Api = createApi({
  reducerPath: "v2Api",
  baseQuery,
  tagTypes: ["Page", "Workspace", "Look", "Detail", "Work", "Access"],
  keepUnusedDataFor: 300,
  endpoints: (build) => ({
    getPage: build.query<PageData, RangeArgs>({
      query: ({ page, start, end, sample, params }) => ({ url: `pages/${page}`, params: { start, end, ...(sample ? { sample: true } : {}), ...params } }),
      providesTags: (_r, _e, { page }) => [{ type: "Page", id: page }],
    }),
    getStarterTasks: build.query<{ total: number; needs_filling?: number; missing: { id: string; title: string; priority: string; area: string }[] }, string>({
      query: (page) => `pages/${page}/starter-tasks`,
      providesTags: (_r, _e, page) => [{ type: "Page", id: `starter:${page}` }],
    }),
    bringInStarterTasks: build.mutation<{ made: string[]; filled?: string[]; failed: { id: string; error: string }[] }, { page: string; connectionKey: string; board_list: string }>({
      query: ({ page, ...body }) => ({ url: `pages/${page}/starter-tasks`, method: "POST", body }),
      invalidatesTags: (_r, _e, { page }) => [{ type: "Page", id: `starter:${page}` }],
    }),
    getConnections: build.query<ConnectionsData, string>({
      query: (page) => `pages/${page}/connections`,
    }),
    getWorkspace: build.query<Workspace, string>({
      query: (page) => `pages/${page}/workspace`,
      providesTags: (_r, _e, page) => [{ type: "Workspace", id: page }],
    }),
    getMasterLook: build.query<PageLook, void>({
      query: () => "master-template/look",
      providesTags: [{ type: "Look", id: "master-template-v2" }],
    }),
    saveMasterLook: build.mutation<PageLook, PageLook>({
      query: (data) => ({ url: "master-template/look", method: "PUT", body: data }),
      invalidatesTags: [{ type: "Look", id: "master-template-v2" }],
    }),
    getLook: build.query<PageLook, string>({
      query: (page) => `pages/${page}/look`,
      providesTags: (_r, _e, page) => [{ type: "Look", id: page }],
    }),
    saveLook: build.mutation<PageLook, { page: string; data: PageLook }>({
      query: ({ page, data }) => ({ url: `pages/${page}/look`, method: "PUT", body: data }),
      // Show the new look straight away, before the server answers.
      async onQueryStarted({ page, data }, { dispatch, queryFulfilled }) {
        const patch = dispatch(v2Api.util.updateQueryData("getLook", page, () => data));
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
      invalidatesTags: (_r, _e, { page }) => [{ type: "Look", id: page }],
    }),
    saveWorkspace: build.mutation<Workspace, { page: string; data: Workspace }>({
      query: ({ page, data }) => ({ url: `pages/${page}/workspace`, method: "PUT", body: data }),
      invalidatesTags: (_r, _e, { page }) => [{ type: "Workspace", id: page }],
    }),
    updateRowMeta: build.mutation<RowMeta, { page: string; row: string; change: Record<string, unknown> }>({
      query: ({ page, row, change }) => ({ url: `pages/${page}/rows/${encodeURIComponent(row)}/meta`, method: "PUT", body: change }),
      // Patch the cached page so the pop-up and table update at once.
      async onQueryStarted({ page, row }, { dispatch, queryFulfilled, getState }) {
        const { data: meta } = await queryFulfilled;
        for (const entry of v2Api.util.selectInvalidatedBy(getState(), [{ type: "Page", id: page }])) {
          if (entry.endpointName !== "getPage") continue;
          dispatch(v2Api.util.updateQueryData("getPage", entry.originalArgs as { page: string }, (draft) => {
            const r = draft.rows.find((x) => x.id === row);
            if (r) r.meta = meta;
          }));
        }
      },
    }),
    /** Change a record's own fields (pages that own their records, e.g. an order line's step). */
    updateRow: build.mutation<unknown, { page: string; row: string; changes: Record<string, unknown> }>({
      query: ({ page, row, changes }) => ({ url: `pages/${page}/rows/${encodeURIComponent(row)}`, method: "PATCH", body: changes }),
      invalidatesTags: (_r, _e, { page }) => [{ type: "Page", id: page }],
    }),
    /** Add records by hand or from a CSV. With a CSV and no commit, only previews. */
    createRows: build.mutation<{ ok: boolean; id?: string; preview?: Record<string, unknown>; lines?: Record<string, unknown>[]; added?: number; skipped?: number; duplicate?: boolean }, { page: string; data: Record<string, unknown> }>({
      query: ({ page, data }) => ({ url: `pages/${page}/rows`, method: "POST", body: data }),
      invalidatesTags: (_r, _e, { page, data }) => (data.csv_b64 && !data.commit ? [] : [{ type: "Page", id: page }]),
    }),
    /** Extra detail for one record, loaded when its pop-up opens (e.g. a wholesale buyer's analytics + work log). */
    getRowDetail: build.query<Record<string, unknown>, { page: string; row: string }>({
      query: ({ page, row }) => `pages/${page}/rows/${encodeURIComponent(row)}/detail`,
      providesTags: (_r, _e, { page, row }) => [{ type: "Detail", id: `${page}:${row}` }],
    }),
    /** What people and bots reported doing on this page's tasks, by person and day. */
    getWorkDone: build.query<WorkDone, { page: string; days?: number }>({
      query: ({ page, days }) => ({ url: `pages/${page}/work-done`, params: { days } }),
    }),
    getWork: build.query<{ work: WorkEntry[] }, { page: string; row: string }>({
      query: ({ page, row }) => `pages/${page}/rows/${encodeURIComponent(row)}/work`,
      providesTags: (_r, _e, { page, row }) => [{ type: "Work", id: `${page}:${row}` }],
    }),
    addWork: build.mutation<WorkEntry, { page: string; row: string; data: Partial<WorkEntry> }>({
      query: ({ page, row, data }) => ({ url: `pages/${page}/rows/${encodeURIComponent(row)}/work`, method: "POST", body: data }),
      invalidatesTags: (_r, _e, { page, row }) => [{ type: "Work", id: `${page}:${row}` }],
    }),
    deleteWork: build.mutation<unknown, { page: string; row: string; id: number }>({
      query: ({ page, id }) => ({ url: `pages/${page}/work/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, { page, row }) => [{ type: "Work", id: `${page}:${row}` }],
    }),
    /** What the signed-in person may open (admins: everything). */
    getMe: build.query<V2Me, void>({ query: () => "me", providesTags: ["Access"] }),
    getAccess: build.query<AccessData, void>({ query: () => "access", providesTags: ["Access"] }),
    saveGrants: build.mutation<unknown, { userId: number; grants: Record<string, Grant | { level: null }> }>({
      query: ({ userId, grants }) => ({ url: `access/users/${userId}`, method: "PUT", body: { grants } }),
      invalidatesTags: ["Access"],
    }),
    setActive: build.mutation<unknown, { userId: number; active: boolean }>({
      query: ({ userId, active }) => ({ url: `access/users/${userId}/active`, method: "POST", body: { active } }),
      invalidatesTags: ["Access"],
    }),
    invite: build.mutation<{ id: number; temp_password: string }, { name: string; email: string; grants: Record<string, Grant> }>({
      query: (body) => ({ url: "access/invite", method: "POST", body }),
      invalidatesTags: ["Access"],
    }),
    saveAccessSettings: build.mutation<unknown, { signup: "open" | "closed" }>({
      query: (body) => ({ url: "access/settings", method: "PUT", body }),
      invalidatesTags: ["Access"],
    }),
    /** Sync now: ask the server to pull fresh data from the page's live sources. */
    syncPage: build.mutation<{ started: boolean }, { page: string; start?: string; end?: string }>({
      query: ({ page, start, end }) => ({ url: `pages/${page}/sync`, method: "POST", params: { start, end } }),
    }),
    getSyncStatus: build.query<{ syncing: boolean }, string>({
      query: (page) => `pages/${page}/sync`,
    }),
    getSeries: build.query<SeriesData, { page: string; row: string; start?: string; end?: string }>({
      query: ({ page, row, start, end }) => ({ url: `pages/${page}/series`, params: { row, start, end } }),
    }),
  }),
});

export const { useGetStarterTasksQuery, useBringInStarterTasksMutation, useGetConnectionsQuery, useSyncPageMutation, useLazyGetSyncStatusQuery, useGetMasterLookQuery, useSaveMasterLookMutation, useGetPageQuery, useGetSeriesQuery, useGetWorkspaceQuery, useSaveWorkspaceMutation, useUpdateRowMetaMutation, useGetLookQuery, useSaveLookMutation, useUpdateRowMutation, useCreateRowsMutation, useGetRowDetailQuery, useGetWorkDoneQuery, useGetWorkQuery, useAddWorkMutation, useDeleteWorkMutation, useGetMeQuery, useGetAccessQuery, useSaveGrantsMutation, useSetActiveMutation, useInviteMutation, useSaveAccessSettingsMutation } = v2Api

export interface WorkEntry {
  id: number;
  row_id: string;
  row_title: string;
  occurred_on: string;
  who: string;
  how: string;
  what: string;
  outcome: string;
  qty: number | null;
  created_by: string;
}

export interface WorkDone {
  since: string;
  days: string[];
  people: { name: string; total: number; reports: number; by_day: Record<string, number> }[];
  reports: { id: number; item_id: number; report_date: string; work_done: string; quantity: number | null; proof_url: string | null; blockers: string | null; actor_name: string; task: string; style: string }[];
};

export interface Grant { level: "view" | "edit"; hidden_tabs: string[] }
export interface V2Me { id: number; name: string; role: string; admin: boolean; pages: Record<string, Grant>; blocked?: string[] }
export interface AccessUser { id: number; name: string; email: string; role: string; active: boolean; last_seen: string; created_at: string; must_change_password: boolean; grants: Record<string, Grant> }
export interface SafetyCheck { key: string; tone: "bad" | "warn" | "good"; title: string; text: string; fix: string; who: { id: number; name: string }[]; action: string }
export interface AccessData {
  users: AccessUser[];
  settings: { signup: "open" | "closed" };
  checks: SafetyCheck[];
  activity: { id: number; at: string; user_name: string; action: string; page: string; detail: string }[];
}

export type ConnectionStatus = "ok" | "stale" | "error" | "not_connected" | "sample";
export interface ConnectionCard {
  key: string;
  name: string;
  kind: string;
  used_for: string;
  status: ConnectionStatus;
  message: string;
  last_success_at: string | null;
  records: number | null;
  needs: { label: string; ok: boolean }[];
  stores: { store: string; status: ConnectionStatus; message: string }[];
}
export interface ConnectionsData {
  connections: ConnectionCard[];
  checks: { key: string; label: string; ok: boolean | null; detail: string }[];
  checked_at: string;
}

