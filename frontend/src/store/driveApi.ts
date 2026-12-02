import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import type { PipelineItem } from "../components/designer/pipelineShared";

const driveBaseQuery = fetchBaseQuery({
  baseUrl: "/api/v1",
  prepareHeaders: (headers) => {
    const token = localStorage.getItem("tdo_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  },
  responseHandler: async (response) => {
    if (response.status === 401) {
      if (!window.location.pathname.includes("/login")) {
        localStorage.removeItem("tdo_token");
        localStorage.removeItem("tdo_user");
        window.location.href = "/login";
      }
      const err = await response.json().catch(() => ({ detail: "Unauthorized" }));
      return { error: { status: 401, data: err } };
    }
    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: response.statusText }));
      return { error: { status: response.status, data: err } };
    }
    return response.json();
  },
});

export type DriveItem = {
  id: string;
  name: string;
  mimeType: string;
  thumbnailUrl?: string | null;
  size?: number | null;
  modifiedTime?: string | null;
  parentId?: string | null;
};

export type DriveFolderItemsResponse = {
  folderId: string;
  folders: DriveItem[];
  files: DriveItem[];
  nextPageToken?: string | null;
};

export type DriveConnectionResponse = {
  connected: boolean;
  details?: string;
  error?: string;
  serviceAccountEmail?: string;
};

export type DriveConnection = {
  id: number;
  connection_key: string;
  label: string;
  folder_url: string;
  folder_id: string;
  owner_user_id: number;
  viewer_emails: string;
  editor_emails: string;
  created_at?: string;
};

export type DriveResolveResponse = {
  folderId: string;
  name: string;
};

export type DriveFileMetadataResponse = {
  fileId: string;
  fileName: string;
  mimeType: string;
  size?: number | null;
  lastModified?: string | null;
  folderId?: string | null;
  thumbnailUrl?: string | null;
};

export type DriveUploadPayload = {
  fileName: string;
  folderId: string;
  mimeType: string;
  contentBase64: string;
  connectionKey?: string;
  sourceFileId?: string;
};

export type DriveUpdatePayload = {
  mimeType: string;
  contentBase64: string;
  connectionKey?: string;
};

export type DriveFolderCreatePayload = {
  folderName: string;
  parentFolderId?: string;
  connectionKey?: string;
};

export type DriveConnectionPayload = {
  label: string;
  folder_url: string;
  viewer_emails?: string;
  editor_emails?: string;
};

export type DriveAuthStatus = {
  linked: boolean;
  googleEmail?: string | null;
};

export type DriveTag = {
  id: number;
  name: string;
  usageCount?: number;
};

export type DesignerSheetUploadResponse = {
  id: number;
  driveFileId?: string | null;
  spreadsheetId?: string | null;
  sheetName: string;
  sourceType?: "upload" | "google_sheet" | "image_upload" | "image_url";
  imageCount: number;
};

export type DesignerImage = {
  id: number;
  sheetId: number;
  imageUrl: string;
  rowNumber: number;
  driveFileId?: string | null;
  sheetName: string;
  connectionKey: string;
  sourceType?: "upload" | "google_sheet" | "image_upload" | "image_url";
  spreadsheetId?: string | null;
  sheetUrl?: string | null;
  filename: string;
  /** Column A of the sheet row, for images linked from the Retouching Lifestyle Image column. */
  sku?: string | null;
};

export type DesignerTrackerField = {
  key: string;
  label: string;
  value: string;
  section: string;
  editable: boolean;
};

export type DesignerTrackerStage = {
  key: string;
  label: string;
  deliverable: string;
  status: string;
  assigned_to: string[];
  date: string;
  output: string;
  notes: string;
  progress: number;
  fields: DesignerTrackerField[];
};

export type DesignerLinkedWorkOrder = {
  id: number;
  display_id?: string | null;
  title: string;
  status: string;
  priority: string;
  created_at?: string | null;
  deadline?: string | null;
  progress_percent?: number | null;
  assignee_names?: string | null;
  created_by_name?: string | null;
};

export type DesignerTaskTrackerResponse = {
  source: {
    spreadsheet_id: string;
    sheet_name: string;
    gid?: number | null;
    sheet_url: string;
  };
  sheet_row: number;
  task_id: string;
  content_type: string;
  overall_progress: number;
  current_stage: string;
  fields: DesignerTrackerField[];
  brief_fields: DesignerTrackerField[];
  stages: DesignerTrackerStage[];
  linked_work_orders: DesignerLinkedWorkOrder[];
};

export type DesignerTaskTrackerImagePreview = {
  url: string;
  title?: string;
  sourceUrl?: string;
};

export type DesignerTaskTrackerCellLink = {
  url: string;
  title?: string;
  sourceUrl?: string;
  mimeType?: string;
  assetKind?: string;
  streamUrl?: string;
};

export type DesignerTaskTrackerCellAsset = DesignerTaskTrackerCellLink & {
  preview?: DesignerTaskTrackerImagePreview;
};

export type DesignerTaskTrackerSheetColumn = {
  key: string;
  header: string;
  index: number;
  letter: string;
  defaultVisible: boolean;
  dropdownOptions: string[];
  editable: boolean;
};

export type DesignerTaskTrackerSheetRow = {
  rowNumber: number;
  taskId: string;
  cells: Record<string, string>;
  values: string[];
  thumbnail?: string | null;
  cellDropdownOptions?: Record<string, string[]>;
  cellImagePreviews?: Record<string, DesignerTaskTrackerImagePreview>;
  cellLinks?: Record<string, DesignerTaskTrackerCellLink>;
  cellAssets?: Record<string, DesignerTaskTrackerCellAsset[]>;
};

export type DesignerTaskTrackerSheetResponse = {
  source: {
    spreadsheet_id: string;
    sheet_name: string;
    gid?: number | null;
    sheet_url: string;
  };
  columns: DesignerTaskTrackerSheetColumn[];
  rows: DesignerTaskTrackerSheetRow[];
  totalRows: number;
  visibleDefaultColumns: string[];
  dropdownOptions: Record<string, string[]>;
  selectedRowNumber?: number | null;
  matchStatus?: "matched" | "fallback" | "all" | string;
  matchMessage?: string;
};

export const driveApi = createApi({
  reducerPath: "driveApi",
  baseQuery: driveBaseQuery,
  tagTypes: ["DriveConnection", "DriveFolders", "DriveItems", "DriveConnections", "DriveTags", "DesignerImages", "DesignerPipeline", "DesignerTaskTracker"],
  endpoints: (builder) => ({
    getDriveConnection: builder.query<DriveConnectionResponse, void>({
      query: () => ({ url: "/drive/connection" }),
      providesTags: ["DriveConnection"],
      keepUnusedDataFor: 120,
    }),
    getDriveFolderItems: builder.query<
      DriveFolderItemsResponse,
      { folderId: string; search?: string; limit?: number; pageToken?: string; globalSearch?: boolean; includeTags?: boolean; connectionKey?: string; mimeType?: string }
    >({
      query: ({ folderId, search = "", limit = 100, pageToken = "", globalSearch = false, includeTags = false, connectionKey = "", mimeType = "" }) => ({
        url: `/drive/folders/${encodeURIComponent(folderId)}/items`,
        params: { search, limit, page_token: pageToken, global_search: globalSearch, includeTags, connectionKey: connectionKey || undefined, mimeType: mimeType || undefined },
      }),
      providesTags: ["DriveItems"],
      keepUnusedDataFor: 120,
    }),
    getDriveFileMetadata: builder.query<DriveFileMetadataResponse, string>({
      query: (fileId) => ({ url: `/drive/file/${encodeURIComponent(fileId)}/metadata` }),
      keepUnusedDataFor: 120,
    }),
    uploadDriveFile: builder.mutation<DriveFileMetadataResponse, DriveUploadPayload>({
      query: (payload) => ({
        url: "/drive/file",
        method: "POST",
        body: payload,
      }),
      invalidatesTags: ["DriveItems"],
    }),
    createDriveFolder: builder.mutation<DriveItem, DriveFolderCreatePayload>({
      query: ({ folderName, parentFolderId = "root", connectionKey }) => ({
        url: "/drive/folder",
        method: "POST",
        body: { folderName, parentFolderId, connectionKey },
      }),
      invalidatesTags: ["DriveItems"],
    }),
    overwriteDriveFile: builder.mutation<DriveFileMetadataResponse, { fileId: string; payload: DriveUpdatePayload }>({
      query: ({ fileId, payload }) => ({
        url: `/drive/file/${encodeURIComponent(fileId)}`,
        method: "PUT",
        body: payload,
      }),
      invalidatesTags: ["DriveItems"],
    }),
    deleteDriveFile: builder.mutation<{ ok: boolean }, { fileId: string; connectionKey: string }>({
      query: ({ fileId, connectionKey }) => ({
        url: `/drive/file/${encodeURIComponent(fileId)}`,
        method: "DELETE",
        params: { connectionKey },
      }),
      invalidatesTags: ["DriveItems"],
    }),
    getDriveConnections: builder.query<DriveConnection[], void>({
      query: () => ({ url: "/drive/connections" }),
      providesTags: ["DriveConnections"],
    }),
    getDriveConnectionByKey: builder.query<DriveConnection, string>({
      query: (key) => ({ url: `/drive/connections/${encodeURIComponent(key)}` }),
      providesTags: ["DriveConnections"],
    }),
    createDriveConnection: builder.mutation<DriveConnection, DriveConnectionPayload>({
      query: (payload) => ({
        url: "/drive/connections",
        method: "POST",
        body: payload,
      }),
      invalidatesTags: ["DriveConnections"],
    }),
    updateDriveConnection: builder.mutation<DriveConnection, { connectionKey: string; payload: DriveConnectionPayload }>({
      query: ({ connectionKey, payload }) => ({
        url: `/drive/connections/${encodeURIComponent(connectionKey)}`,
        method: "PUT",
        body: payload,
      }),
      invalidatesTags: ["DriveConnections"],
    }),
    deleteDriveConnection: builder.mutation<{ ok: boolean }, string>({
      query: (connectionKey) => ({
        url: `/drive/connections/${encodeURIComponent(connectionKey)}`,
        method: "DELETE",
      }),
      invalidatesTags: ["DriveConnections"],
    }),
    resolveDriveFolder: builder.query<DriveResolveResponse, string>({
      query: (url) => ({ url: "/drive/connections/resolve", params: { url } }),
    }),
    getDriveServiceAccountEmail: builder.query<{ connected: boolean; serviceAccountEmail?: string }, void>({
      query: () => ({ url: "/drive/connections/service-account-email" }),
    }),
    getDriveAuthStatus: builder.query<DriveAuthStatus, void>({
      query: () => ({ url: "/drive/auth/status" }),
      providesTags: ["DriveConnections"],
    }),
    getDriveAuthUrl: builder.query<{ url: string }, void>({
      query: () => ({ url: "/drive/auth/url" }),
    }),
    disconnectDriveAuth: builder.mutation<{ ok: boolean }, void>({
      query: () => ({ url: "/drive/auth/disconnect", method: "POST" }),
      invalidatesTags: ["DriveConnections"],
    }),
    searchDriveTags: builder.query<DriveTag[], { query?: string; limit?: number }>({
      query: ({ query = "", limit = 25 }) => ({ url: "/drive/tags", params: { query, limit } }),
      providesTags: ["DriveTags"],
    }),
    getDriveImageTags: builder.query<DriveTag[], { fileId: string; connectionKey?: string }>({
      query: ({ fileId, connectionKey }) => ({
        url: `/drive/images/${encodeURIComponent(fileId)}/tags`,
        params: { connectionKey: connectionKey || undefined },
      }),
      providesTags: ["DriveTags"],
    }),
    updateDriveImageTags: builder.mutation<DriveTag[], { fileId: string; tags: string[]; connectionKey?: string }>({
      query: ({ fileId, tags, connectionKey }) => ({
        url: `/drive/images/${encodeURIComponent(fileId)}/tags`,
        method: "PUT",
        body: { tags, connectionKey },
      }),
      // No invalidatesTags: optimistic updates via updateQueryData in DrivePage handle cache sync
    }),
    updateDriveImagesTags: builder.mutation<{ fileIds: string[]; tags: DriveTag[] }, { fileIds: string[]; tags: string[]; connectionKey?: string }>({
      query: ({ fileIds, tags, connectionKey }) => ({
        url: "/drive/images/tags",
        method: "PUT",
        body: { fileIds, tags, connectionKey },
      }),
      invalidatesTags: ["DriveTags"],
    }),
    uploadDesignerSheet: builder.mutation<DesignerSheetUploadResponse, { file: File; connectionKey: string; folderId?: string }>({
      query: ({ file, connectionKey, folderId = "root" }) => {
        const body = new FormData();
        body.append("sheet", file);
        body.append("connectionKey", connectionKey);
        body.append("folderId", folderId);
        return { url: "/designer/sheets", method: "POST", body };
      },
      invalidatesTags: ["DesignerImages", "DriveItems"],
    }),
    connectDesignerGoogleSheet: builder.mutation<DesignerSheetUploadResponse, { sheetUrl: string; connectionKey: string }>({
      query: (payload) => ({
        url: "/designer/google-sheets",
        method: "POST",
        body: payload,
      }),
      invalidatesTags: ["DesignerImages"],
    }),
    refreshDesignerSheet: builder.mutation<DesignerSheetUploadResponse, number>({
      query: (sheetId) => ({
        url: `/designer/sheets/${sheetId}/refresh`,
        method: "POST",
      }),
      invalidatesTags: ["DesignerImages"],
    }),
    uploadDesignerImage: builder.mutation<DesignerSheetUploadResponse, { file: File; connectionKey: string; folderId?: string }>({
      query: ({ file, connectionKey, folderId = "root" }) => {
        const body = new FormData();
        body.append("image", file);
        body.append("connectionKey", connectionKey);
        body.append("folderId", folderId);
        return { url: "/designer/images/upload", method: "POST", body };
      },
      invalidatesTags: ["DesignerImages", "DriveItems"],
    }),
    addDesignerImageUrl: builder.mutation<DesignerSheetUploadResponse, { imageUrl: string; connectionKey: string; folderId?: string }>({
      query: (payload) => ({
        url: "/designer/image-urls",
        method: "POST",
        body: payload,
      }),
      invalidatesTags: ["DesignerImages", "DriveItems"],
    }),
    getDesignerImages: builder.query<DesignerImage[], { connectionKey: string; search?: string; limit?: number }>({
      query: ({ connectionKey, search = "", limit = 100 }) => ({
        url: "/designer/images",
        params: { connectionKey, search, limit },
      }),
      providesTags: ["DesignerImages"],
      keepUnusedDataFor: 120,
    }),
    getDesignerSheetOptions: builder.query<{ sheetName: string | null; columns: { name: string; options: string[] }[] }, { connectionKey: string }>({
      query: ({ connectionKey }) => ({
        url: "/designer/sheet-options",
        params: { connectionKey },
      }),
      providesTags: ["DesignerImages"],
      keepUnusedDataFor: 300,
    }),
    getDesignerTaskTracker: builder.query<
      DesignerTaskTrackerResponse,
      { connectionKey: string; sheetRowId?: number | null; taskId?: string; itemLabel?: string }
    >({
      query: ({ connectionKey, sheetRowId, taskId = "", itemLabel = "" }) => ({
        url: "/designer/task-tracker",
        params: {
          connectionKey,
          sheetRowId: sheetRowId ?? undefined,
          taskId: taskId || undefined,
          itemLabel: itemLabel || undefined,
        },
      }),
      providesTags: (_result, _error, arg) => [{ type: "DesignerTaskTracker", id: `${arg.connectionKey}:${arg.sheetRowId ?? arg.taskId ?? ""}` }],
      keepUnusedDataFor: 30,
    }),
    updateDesignerTaskTrackerCell: builder.mutation<
      DesignerTaskTrackerResponse,
      { connectionKey: string; sheetRowId?: number | null; taskId?: string; field: string; value: string }
    >({
      query: (body) => ({
        url: "/designer/task-tracker/cell",
        method: "PATCH",
        body,
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: "DesignerTaskTracker", id: `${arg.connectionKey}:${arg.sheetRowId ?? arg.taskId ?? ""}` }],
    }),

    getDesignerTaskTrackerSheet: builder.query<
      DesignerTaskTrackerSheetResponse,
      { connectionKey: string; sheetRowId?: number | null; taskId?: string; itemLabel?: string; allRows?: boolean; limit?: number }
    >({
      query: ({ connectionKey, sheetRowId, taskId = "", itemLabel = "", allRows = false, limit = 100 }) => ({
        url: "/designer/task-tracker/sheet",
        params: {
          connectionKey,
          sheetRowId: sheetRowId ?? undefined,
          taskId: taskId || undefined,
          itemLabel: itemLabel || undefined,
          allRows,
          limit,
        },
      }),
      providesTags: (_result, _error, arg) => [{ type: "DesignerTaskTracker", id: `sheet:${arg.connectionKey}:${arg.sheetRowId ?? arg.taskId ?? arg.itemLabel ?? "all"}` }],
      keepUnusedDataFor: 30,
    }),
    updateDesignerTaskTrackerSheetCell: builder.mutation<
      DesignerTaskTrackerSheetResponse,
      { connectionKey: string; rowNumber: number; columnKey?: string; columnIndex?: number; value: string }
    >({
      query: (body) => ({
        url: "/designer/task-tracker/sheet/cell",
        method: "PATCH",
        body,
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: "DesignerTaskTracker", id: `sheet:${arg.connectionKey}:${arg.rowNumber}` }, "DesignerTaskTracker"],
    }),

    addDesignerTaskTrackerSheetRow: builder.mutation<
      DesignerTaskTrackerSheetResponse,
      { connectionKey: string }
    >({
      query: (body) => ({
        url: "/designer/task-tracker/sheet/row",
        method: "POST",
        body,
      }),
      invalidatesTags: ["DesignerTaskTracker", "DesignerPipeline"],
    }),
    deleteDesignerTaskTrackerSheetRow: builder.mutation<
      DesignerTaskTrackerSheetResponse,
      { connectionKey: string; rowNumber: number }
    >({
      query: (body) => ({
        url: "/designer/task-tracker/sheet/row",
        method: "DELETE",
        body,
      }),
      invalidatesTags: ["DesignerTaskTracker", "DesignerPipeline"],
    }),
    addDesignerTaskTrackerSheetColumn: builder.mutation<
      DesignerTaskTrackerSheetResponse,
      { connectionKey: string; name: string }
    >({
      query: (body) => ({
        url: "/designer/task-tracker/sheet/column",
        method: "POST",
        body,
      }),
      invalidatesTags: ["DesignerTaskTracker"],
    }),
    renameDesignerTaskTrackerSheetColumn: builder.mutation<
      DesignerTaskTrackerSheetResponse,
      { connectionKey: string; columnIndex: number; name: string }
    >({
      query: (body) => ({
        url: "/designer/task-tracker/sheet/column",
        method: "PATCH",
        body,
      }),
      invalidatesTags: ["DesignerTaskTracker"],
    }),
    deleteDesignerTaskTrackerSheetColumn: builder.mutation<
      DesignerTaskTrackerSheetResponse,
      { connectionKey: string; columnIndex: number }
    >({
      query: (body) => ({
        url: "/designer/task-tracker/sheet/column",
        method: "DELETE",
        body,
      }),
      invalidatesTags: ["DesignerTaskTracker"],
    }),
    updateDesignerImageDriveFile: builder.mutation<{ ok: boolean; id: number; driveFileId: string }, { imageId: number; driveFileId: string }>({
      query: ({ imageId, driveFileId }) => ({
        url: `/designer/images/${imageId}/drive-file`,
        method: "PUT",
        body: { driveFileId },
      }),
      invalidatesTags: ["DesignerImages"],
    }),
    getDesignerPipelineStages: builder.query<
      { id: number; name: string; stage_order: number; stage_type: string }[],
      { connectionKey: string }
    >({
      query: ({ connectionKey }) => ({
        url: "/designer/pipeline/stages",
        params: { connectionKey },
      }),
      providesTags: ["DesignerPipeline"],
      keepUnusedDataFor: 300,
    }),
    getDesignerPipelineItems: builder.query<
      PipelineItem[],
      { connectionKey: string }
    >({
      query: ({ connectionKey }) => ({
        url: "/designer/pipeline/items",
        params: { connectionKey },
      }),
      providesTags: ["DesignerPipeline"],
      keepUnusedDataFor: 60,
    }),
    createPipelineItem: builder.mutation<
      any,
      { connectionKey: string; imageId?: number; imageUrl?: string; imageLabel?: string; label?: string; status?: string; style?: string; priority?: string; assignedUser?: string; dueDate?: string; note?: string; boardList?: string }
    >({
      query: ({ boardList, ...payload }) => ({
        url: "/designer/pipeline/items",
        method: "POST",
        body: {
          ...payload,
          board_list: boardList,
        },
      }),
      invalidatesTags: ["DesignerPipeline"],
    }),
    advancePipelineItem: builder.mutation<
      any,
      { itemId: number; action: string }
    >({
      query: ({ itemId, action }) => ({
        url: `/designer/pipeline/items/${itemId}/advance`,
        method: "POST",
        body: { action },
      }),
      invalidatesTags: ["DesignerPipeline"],
    }),
    rejectPipelineItem: builder.mutation<any, number>({
      query: (itemId) => ({
        url: `/designer/pipeline/items/${itemId}/reject`,
        method: "POST",
      }),
      invalidatesTags: ["DesignerPipeline"],
    }),
    syncDesignerPipelineWithSheet: builder.mutation<
      { ok: boolean; synced_new_count: number; total_pipeline_items: number },
      { connectionKey: string }
    >({
      query: ({ connectionKey }) => ({
        url: "/designer/pipeline/sync-sheet",
        method: "POST",
        params: { connectionKey },
      }),
      invalidatesTags: ["DesignerPipeline"],
    }),
    deletePipelineItem: builder.mutation<{ ok: boolean; deleted_id: number }, number>({
      query: (itemId) => ({
        url: `/designer/pipeline/items/${itemId}`,
        method: "DELETE",
      }),
      invalidatesTags: ["DesignerPipeline"],
    }),
    /* monday-style settable fields. Optimistic patch keeps the drag/click instant;
       no invalidation, so a slider drag isn't stomped by a refetch. The 30s poll
       reconciles with server truth (and picks up teammates' changes). */
    updatePipelineItemMeta: builder.mutation<
      any,
      {
        connectionKey: string;
        itemId: number;
        priority?: string;
        progress?: number;
        status?: string;
        label?: string;
        startDate?: string;
        endDate?: string;
        dueDate?: string;
        note?: string;
        employeeNote?: string;
        prompt?: string;
        assignedUser?: string;
        modelImageUrl?: string;
        dressImageUrl?: string;
        bgImageUrl?: string;
        rawImageUrl?: string;
        finalImageUrl?: string;
        videoUrl?: string;
        finalVideoUrl?: string;
        contentType?: string;
        scene?: string;
        lighting?: string;
        quality?: string;
        timeOfDay?: string;
        camera?: string;
        style?: string;
        movement?: string;
        modelPose?: string;
        projectId?: string;
        phaseId?: string;
        /* JSON array of {id, text, done} — the task popup's subtask checklist. */
        subtasks?: string;
        /* JSON {source, images, videos} — full per-task asset lists persisted
           server-side so the whole team sees the same uploads. */
        taskAssets?: string;
        /* JSON {kind_index: {m1, m2, status}} — approval state shared across
           users instead of per-browser localStorage. */
        taskApprovals?: string;
        sourceAssetUrls?: string;
        boardList?: string;
      }
    >({
      query: ({
        itemId,
        priority,
        progress,
        status,
        label,
        startDate,
        endDate,
        dueDate,
        note,
        employeeNote,
        prompt,
        assignedUser,
        modelImageUrl,
        dressImageUrl,
        bgImageUrl,
        rawImageUrl,
        finalImageUrl,
        videoUrl,
        finalVideoUrl,
        contentType,
        scene,
        lighting,
        quality,
        timeOfDay,
        camera,
        style,
        movement,
        modelPose,
        projectId,
        phaseId,
        subtasks,
        taskAssets,
        taskApprovals,
        sourceAssetUrls,
        boardList,
      }) => ({
        url: `/designer/pipeline/items/${itemId}`,
        method: "PATCH",
        body: {
          priority,
          progress,
          status,
          label,
          start_date: startDate,
          end_date: endDate,
          due_date: dueDate,
          note,
          employee_note: employeeNote,
          prompt,
          assigned_user: assignedUser,
          model_image_url: modelImageUrl,
          dress_image_url: dressImageUrl,
          background_image_url: bgImageUrl,
          raw_image_url: rawImageUrl,
          final_image_url: finalImageUrl,
          video_url: videoUrl,
          final_video_url: finalVideoUrl,
          content_type: contentType,
          scene,
          lighting,
          quality,
          time_of_day: timeOfDay,
          camera,
          style,
          movement,
          model_pose: modelPose,
          project_id: projectId,
          phase_id: phaseId,
          subtasks,
          task_assets: taskAssets,
          task_approvals: taskApprovals,
          source_asset_urls: sourceAssetUrls,
          board_list: boardList,
        },
      }),
      async onQueryStarted(
        {
          connectionKey,
          itemId,
          priority,
          progress,
          status,
          label,
          startDate,
          endDate,
          dueDate,
          note,
          employeeNote,
          prompt,
          assignedUser,
          modelImageUrl,
          dressImageUrl,
          bgImageUrl,
          rawImageUrl,
          finalImageUrl,
          videoUrl,
          finalVideoUrl,
          contentType,
          scene,
          lighting,
          quality,
          timeOfDay,
          camera,
          style,
          movement,
          modelPose,
          projectId,
          phaseId,
          subtasks,
          taskAssets,
          taskApprovals,
          sourceAssetUrls,
          boardList,
        },
        { dispatch, queryFulfilled },
      ) {
        const patch = dispatch(
          driveApi.util.updateQueryData("getDesignerPipelineItems", { connectionKey }, (draft) => {
            const it = draft.find((i) => i.id === itemId);
            if (!it) return;
            if (priority !== undefined) it.priority = priority;
            if (progress !== undefined) it.progress = progress;
            if (status !== undefined) it.manual_status = status;
            if (label !== undefined && label.trim()) it.image_label = label.trim();
            if (startDate !== undefined) it.start_date = startDate || null;
            if (endDate !== undefined) it.end_date = endDate || null;
            if (dueDate !== undefined) it.due_date = dueDate || null;
            if (note !== undefined) it.note = note;
            if (employeeNote !== undefined) it.employee_note = employeeNote;
            if (prompt !== undefined) it.prompt = prompt;
            if (assignedUser !== undefined) it.assigned_user = assignedUser || null;
            if (modelImageUrl !== undefined) it.model_image_url = modelImageUrl;
            if (dressImageUrl !== undefined) it.dress_image_url = dressImageUrl;
            if (bgImageUrl !== undefined) it.background_image_url = bgImageUrl;
            if (rawImageUrl !== undefined) it.raw_image_url = rawImageUrl;
            if (finalImageUrl !== undefined) it.final_image_url = finalImageUrl;
            if (videoUrl !== undefined) it.video_url = videoUrl;
            if (finalVideoUrl !== undefined) it.final_video_url = finalVideoUrl;
            if (contentType !== undefined) it.content_type = contentType;
            if (scene !== undefined) it.scene = scene;
            if (lighting !== undefined) it.lighting = lighting;
            if (quality !== undefined) it.quality = quality;
            if (timeOfDay !== undefined) it.time_of_day = timeOfDay;
            if (camera !== undefined) it.camera = camera;
            if (style !== undefined) it.style = style;
            if (movement !== undefined) it.movement = movement;
            if (modelPose !== undefined) it.model_pose = modelPose;
            if (projectId !== undefined) it.project_id = projectId;
            if (phaseId !== undefined) it.phase_id = phaseId;
            if (subtasks !== undefined) it.subtasks = subtasks;
            if (taskAssets !== undefined) it.task_assets = taskAssets;
            if (taskApprovals !== undefined) it.task_approvals = taskApprovals;
            if (sourceAssetUrls !== undefined) it.source_asset_urls = sourceAssetUrls;
            if (boardList !== undefined) it.board_list = boardList;
          })
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
    }),
  }),
});

export const {
  useGetDriveConnectionQuery,
  useGetDriveFolderItemsQuery,
  useGetDriveFileMetadataQuery,
  useUploadDriveFileMutation,
  useCreateDriveFolderMutation,
  useOverwriteDriveFileMutation,
  useDeleteDriveFileMutation,
  useGetDriveConnectionsQuery,
  useGetDriveConnectionByKeyQuery,
  useCreateDriveConnectionMutation,
  useUpdateDriveConnectionMutation,
  useDeleteDriveConnectionMutation,
  useLazyResolveDriveFolderQuery,
  useGetDriveServiceAccountEmailQuery,
  useGetDriveAuthStatusQuery,
  useLazyGetDriveAuthUrlQuery,
  useDisconnectDriveAuthMutation,
  useSearchDriveTagsQuery,
  useLazySearchDriveTagsQuery,
  useGetDriveImageTagsQuery,
  useLazyGetDriveImageTagsQuery,
  useUpdateDriveImageTagsMutation,
  useUpdateDriveImagesTagsMutation,
  useUploadDesignerSheetMutation,
  useConnectDesignerGoogleSheetMutation,
  useRefreshDesignerSheetMutation,
  useUploadDesignerImageMutation,
  useAddDesignerImageUrlMutation,
  useGetDesignerImagesQuery,
  useGetDesignerSheetOptionsQuery,
  useGetDesignerTaskTrackerQuery,
  useUpdateDesignerTaskTrackerCellMutation,
  useGetDesignerTaskTrackerSheetQuery,
  useUpdateDesignerTaskTrackerSheetCellMutation,
  useAddDesignerTaskTrackerSheetRowMutation,
  useDeleteDesignerTaskTrackerSheetRowMutation,
  useAddDesignerTaskTrackerSheetColumnMutation,
  useRenameDesignerTaskTrackerSheetColumnMutation,
  useDeleteDesignerTaskTrackerSheetColumnMutation,
  useUpdateDesignerImageDriveFileMutation,
  useGetDesignerPipelineStagesQuery,
  useGetDesignerPipelineItemsQuery,
  useCreatePipelineItemMutation,
  useAdvancePipelineItemMutation,
  useRejectPipelineItemMutation,
  useSyncDesignerPipelineWithSheetMutation,
  useDeletePipelineItemMutation,
  useUpdatePipelineItemMetaMutation,
} = driveApi;
