import { createApi, fetchBaseQuery, BaseQueryFn, FetchArgs, FetchBaseQueryError } from "@reduxjs/toolkit/query/react";
import type { AuditBoardGroup, HealthAuditBoard, HealthAuditStatus, HealthLevel, HealthPage, OpsHealthKind } from "../types/opsHealth";
import type { SheetTagCategory } from "../components/SheetTagsPanel";
import type { Approval, Asset, AssetKind, ChecklistItem, StepFile } from "../components/task_management/model";

/** A health page's own items: subtasks by item key, names the team gave items (titles), items the team added (manual). */
export interface ManualItem { id: string; column_key: string; title: string; created_by: string | null; created_at: string }
export interface ItemSubtasks {
  can_edit: boolean; items: Record<string, ChecklistItem[]>; manual?: ManualItem[];
  /** Set on the dashboard over the sheet's own value, by item key: the item's name, and its level (as Task Management's priority). */
  titles?: Record<string, string>; levels?: Record<string, HealthLevel>;
  hidden_item_keys?: string[];
  audit_template?: HealthAuditBoard;
}
/** Every page drawn by HealthHub that keeps these: the server-built health pages and Products › Product Sync. */
export type EmailAuditPage = `email-${"tdo" | "wdo" | "kos" | "im" | "klaviyo"}`;
/** Wholesale › Overview › Template board: one Master Template board per wholesale store. */
export type WholesaleTemplatePage = `wholesale-${"faire" | "tdo" | "wdo" | "kos" | "ia"}`;
export type HubPageKind = OpsHealthKind | "product-sync" | "pick-desk" | "vendor-tracker"
  | "incoming-batch" | "missing-items" | "listing-queue" | "vendor-coverage" | "product-listing" | "verified-sources"
  | "ads-campaigns" | "ads-adsets" | "ads-ads" | "ads-live-conversions" | "ads-order-tracking"
  | "shipstation-exceptions"
  | "seo-issues" | "seo-pages" | "seo-sitemaps" | "seo-enhancements" | "google-listing-health" | "klaviyo-overview"
  | EmailAuditPage | WholesaleTemplatePage;

export const HEALTH_DETAIL_PAGES = ["inventory", "listings", "customer-service"] as const;
export type HealthDetailKind = (typeof HEALTH_DETAIL_PAGES)[number];
type HealthItemRef = { page: HealthDetailKind; key: string };

export interface HealthItemDetails {
  files: (StepFile & Partial<Pick<Asset, "isVideo" | "addedAt">>)[];
  tags: string[];
  approvals: Record<string, Approval>;
  tag_categories: SheetTagCategory[];
  tag_revision: string;
}
export type HealthItemChange =
  | { target: "files"; op: "add"; kind: AssetKind; value: { url: string; id: string } }
  | { target: "files"; op: "update"; id: string; value: { name: string } }
  | { target: "files"; op: "delete"; id: string }
  | { target: "approvals"; op: "set"; id: string; value: Partial<Approval> }
  | { target: "approvals"; op: "set_all"; status: string };

const itemDetailsTag = ({ page, key }: HealthItemRef) => ({ type: "HealthItemDetails" as const, id: `${page}:${key}` });

const rawBase = fetchBaseQuery({
  baseUrl: "/api",
  prepareHeaders: (headers) => {
    const token = localStorage.getItem("tdo_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  },
});

const baseQuery: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> =
  async (args, api, extraOptions) => {
    const result = await rawBase(args, api, extraOptions);
    if (result.error && result.error.status === 401) {
      if (!window.location.pathname.includes("/login")) {
        localStorage.removeItem("tdo_token");
        localStorage.removeItem("tdo_user");
        window.location.href = "/login";
      }
    }
    return result;
  };

export const merchandisingApi = createApi({
  reducerPath: "merchandisingApi",
  baseQuery,
  keepUnusedDataFor: 900,
  refetchOnFocus: true,
  tagTypes: ["OpsHealthSubtasks", "HealthItemDetails"],
  endpoints: (builder) => ({
    getVendorList: builder.query<any, { force?: boolean } | void>({
      query: (params) => ({
        url: "/merchandising/vendor-list",
        params: params?.force ? { force: 1 } : undefined,
      }),
      keepUnusedDataFor: 0,
    }),
    syncVendorList: builder.mutation<any, void>({
      query: () => ({
        url: "/merchandising/vendor-list/sync",
        method: "POST",
      }),
    }),
    getVendorTracker: builder.query<any, void>({
      query: () => ({ url: "/operations/vendor-tracker" }),
      keepUnusedDataFor: 900,
    }),
    syncVendorTracker: builder.mutation<any, void>({
      query: () => ({
        url: "/operations/vendor-tracker/sync",
        method: "POST",
      }),
    }),
    // Bot health pages: the server keeps each sheet's page fresh for 2 minutes.
    getOpsHealth: builder.query<HealthPage, OpsHealthKind>({
      query: (kind) => ({ url: `/ops-health/${kind}` }),
      keepUnusedDataFor: 600,
    }),
    // Refresh reads the sheet now and swaps the result into the page's cache.
    refreshOpsHealth: builder.mutation<HealthPage, OpsHealthKind>({
      query: (kind) => ({ url: `/ops-health/${kind}`, params: { refresh: true } }),
      async onQueryStarted(kind, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(merchandisingApi.util.upsertQueryData("getOpsHealth", kind, data));
        } catch {
          // The page shows the failed refresh and keeps the data it has.
        }
      },
    }),
    // Subtasks on a health page's items, by item key. Small, so the page re-reads it often.
    getOpsHealthSubtasks: builder.query<ItemSubtasks, HubPageKind>({
      query: (kind) => ({ url: `/ops-health/${kind}/subtasks` }),
      providesTags: (_result, _error, kind) => [{ type: "OpsHealthSubtasks", id: kind }],
      keepUnusedDataFor: 600,
    }),
    // One item's whole list. Saved or not, the page's lists are read again afterwards.
    saveOpsHealthSubtasks: builder.mutation<{ key: string; subtasks: ChecklistItem[] }, { kind: HubPageKind; key: string; subtasks: ChecklistItem[]; previous?: ChecklistItem[] }>({
      query: ({ kind, ...body }) => ({ url: `/ops-health/${kind}/subtasks`, method: "PUT", body }),
      invalidatesTags: (_result, _error, { kind }) => [{ type: "OpsHealthSubtasks", id: kind }],
    }),
    getHealthItemDetails: builder.query<HealthItemDetails, HealthItemRef>({
      query: ({ page, key }) => ({ url: `/ops-health/${page}/item-details`, params: { key } }),
      providesTags: (_result, _error, item) => [itemDetailsTag(item)],
    }),
    changeHealthItemDetails: builder.mutation<HealthItemDetails, HealthItemChange & HealthItemRef>({
      query: ({ page, ...body }) => ({ url: `/ops-health/${page}/item-details`, method: "PATCH", body }),
      invalidatesTags: (_result, _error, item) => [itemDetailsTag(item)],
    }),
    saveHealthItemTagCatalog: builder.mutation<HealthItemDetails, HealthItemRef & { categories: SheetTagCategory[]; selected_tags: string[]; revision: string }>({
      query: ({ page, ...body }) => ({ url: `/ops-health/${page}/item-details/tags`, method: "PUT", body }),
      invalidatesTags: (_result, _error, item) => [itemDetailsTag(item)],
    }),
    // + on a board column: an item the team adds themselves (kept on the dashboard), and removing one.
    addOpsHealthItem: builder.mutation<unknown, { kind: HubPageKind; column: string; title: string; audit_status?: HealthAuditStatus; audit_group?: string }>({
      query: ({ kind, ...body }) => ({ url: `/ops-health/${kind}/items`, method: "POST", body }),
      invalidatesTags: (_result, _error, { kind }) => [{ type: "OpsHealthSubtasks", id: kind }],
    }),
    addOpsHealthBoardGroup: builder.mutation<AuditBoardGroup, { kind: HubPageKind; name: string; color?: string }>({
      query: ({ kind, ...body }) => ({ url: `/ops-health/${kind}/board-groups`, method: "POST", body }),
      invalidatesTags: (_result, _error, { kind }) => [{ type: "OpsHealthSubtasks", id: kind }],
    }),
    deleteOpsHealthBoardColumn: builder.mutation<{ deleted: number }, { kind: HubPageKind; column: string }>({
      query: ({ kind, column }) => ({ url: `/ops-health/${kind}/board-columns/${encodeURIComponent(column)}`, method: "DELETE" }),
      invalidatesTags: (_result, _error, { kind }) => [{ type: "OpsHealthSubtasks", id: kind }],
    }),
    deleteOpsHealthItem: builder.mutation<{ ok: boolean }, { kind: HubPageKind; id: string }>({
      query: ({ kind, id }) => ({ url: `/ops-health/${kind}/items/${encodeURIComponent(id)}`, method: "DELETE" }),
      invalidatesTags: (_result, _error, { kind }) => [{ type: "OpsHealthSubtasks", id: kind }],
    }),
    deleteOpsHealthNativeItem: builder.mutation<{ ok: boolean }, { kind: HubPageKind; key: string }>({
      query: ({ kind, key }) => ({ url: `/ops-health/${kind}/native-items`, method: "DELETE", params: { key } }),
      invalidatesTags: (_result, _error, { kind }) => [{ type: "OpsHealthSubtasks", id: kind }],
    }),
    // Renames one item on the dashboard; "" goes back to the sheet's name. Shows at once.
    saveOpsHealthTitle: builder.mutation<{ key: string; title: string }, { kind: HubPageKind; key: string; title: string }>({
      query: ({ kind, key, title }) => ({ url: `/ops-health/${kind}/title`, method: "PUT", body: { key, title } }),
      async onQueryStarted({ kind, key, title }, { dispatch, queryFulfilled }) {
        const patch = dispatch(merchandisingApi.util.updateQueryData("getOpsHealthSubtasks", kind, (draft) => {
          draft.titles = { ...draft.titles };
          if (title.trim()) draft.titles[key] = title.trim(); else delete draft.titles[key];
        }));
        try { await queryFulfilled; } catch { patch.undo(); }
      },
      invalidatesTags: (_result, _error, { kind, key }) => key.startsWith("audit:") ? [{ type: "OpsHealthSubtasks", id: kind }] : [],
    }),
    // Sets one item's level from the dropdown; "" goes back to the sheet's. Shows at once.
    saveOpsHealthLevel: builder.mutation<{ key: string; level: string }, { kind: HubPageKind; key: string; level: HealthLevel | "" }>({
      query: ({ kind, key, level }) => ({ url: `/ops-health/${kind}/level`, method: "PUT", body: { key, level } }),
      async onQueryStarted({ kind, key, level }, { dispatch, queryFulfilled }) {
        const patch = dispatch(merchandisingApi.util.updateQueryData("getOpsHealthSubtasks", kind, (draft) => {
          draft.levels = { ...draft.levels };
          if (level) draft.levels[key] = level; else delete draft.levels[key];
        }));
        try { await queryFulfilled; } catch { patch.undo(); }
      },
    }),
    updateHealthAuditItem: builder.mutation<unknown, { kind: HubPageKind; id: number; field: "status" | "signals" | "priority"; value: string; previous_value?: string }>({
      query: ({ kind, id, ...body }) => ({ url: `/ops-health/${kind}/audit-items/${id}`, method: "PATCH", body }),
      invalidatesTags: (_result, _error, { kind }) => [{ type: "OpsHealthSubtasks", id: kind }],
    }),
  }),
});

export const {
  useGetVendorListQuery,
  useSyncVendorListMutation,
  useGetVendorTrackerQuery,
  useSyncVendorTrackerMutation,
  useGetOpsHealthQuery,
  useRefreshOpsHealthMutation,
  useGetOpsHealthSubtasksQuery,
  useSaveOpsHealthSubtasksMutation,
  useGetHealthItemDetailsQuery,
  useLazyGetHealthItemDetailsQuery,
  useChangeHealthItemDetailsMutation,
  useSaveHealthItemTagCatalogMutation,
  useSaveOpsHealthTitleMutation,
  useAddOpsHealthItemMutation,
  useAddOpsHealthBoardGroupMutation,
  useDeleteOpsHealthBoardColumnMutation,
  useDeleteOpsHealthItemMutation,
  useDeleteOpsHealthNativeItemMutation,
  useSaveOpsHealthLevelMutation,
  useUpdateHealthAuditItemMutation,
} = merchandisingApi;
