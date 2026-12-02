/**
 * RTK Query API slice for the SEO section.
 *
 * Replaces manual useRef Map caches in:
 *   - SEOPage.tsx              (overview, collections, AI insights)
 *   - AuditReportTab.tsx       (run list, run details: summary/issues/pages)
 *
 * Cache TTL strategy:
 *   - SEO Overview:    3 min  (frequent date switching)
 *   - Collections:     3 min
 *   - AI Insights:     6 hr   (aligned with backend Redis TTL)
 *   - Audit run list:  30 sec (needs to be near-live for polling active runs)
 *   - Run details:     1 hr   (completed runs are immutable — never change)
 *
 * Polling: useGetAuditRunsQuery accepts pollingInterval option.
 *          Components set pollingInterval=3000 when a run is active,
 *          replacing the manual setInterval approach.
 */
import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import type { AuditRun, AuditSummary, AuditIssue, AuditPage } from "../types";

// ── Auth base query — same pattern as adsApi.ts ───────────────────────────
const seoBaseQuery = fetchBaseQuery({
  baseUrl: "/api",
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

// ── Arg types ─────────────────────────────────────────────────────────────
interface DateArgs  { startDate: string; endDate: string; force?: boolean; refreshKey?: number; detail?: boolean }
interface SheetDataArgs { tab?: string; force?: boolean; refreshKey?: number }

export const seoApi = createApi({
  reducerPath: "seoApi",
  baseQuery:   seoBaseQuery,
  keepUnusedDataFor: 180,   // global default: 3 minutes
  refetchOnFocus: true,     // silent background refresh when tab regains focus

  endpoints: (builder) => ({

    // ── GET /api/seo/overview ─────────────────────────────────────────────
    getSEOOverview: builder.query<any, DateArgs>({
      query: ({ startDate, endDate }) =>
        `/seo/overview?start_date=${startDate}&end_date=${endDate}`,
    }),

    // ── GET /api/seo/collections ──────────────────────────────────────────
    getSEOCollections: builder.query<any, DateArgs>({
      query: ({ startDate, endDate }) =>
        `/seo/collections?start_date=${startDate}&end_date=${endDate}`,
    }),

    // ── GET /api/seo/organic-audit ───────────────────────────────────────
    // All "what's bad" data from GA4 organic + Shopify. No crawl required.
    getOrganicAudit: builder.query<any, DateArgs>({
      query: ({ startDate, endDate }) =>
        `/seo/organic-audit?start_date=${startDate}&end_date=${endDate}`,
      keepUnusedDataFor: 1800,   // 30 minutes (matches backend TTL)
    }),

    // ── GET /api/seo/gsc ─────────────────────────────────────────────────
    getGSCReport: builder.query<any, DateArgs>({
      query: ({ startDate, endDate }) =>
        `/seo/gsc?start_date=${startDate}&end_date=${endDate}`,
      keepUnusedDataFor: 1800,   // 30 minutes cache
    }),

    // ── GET /api/seo/gsc/overview ─────────────────────────────────────────
    getGSCOverview: builder.query<any, DateArgs>({
      query: ({ startDate, endDate }) =>
        `/seo/gsc/overview?start_date=${startDate}&end_date=${endDate}`,
      keepUnusedDataFor: 1800,
    }),

    // ── GET /api/seo/gsc/queries ──────────────────────────────────────────
    getGSCQueries: builder.query<any, DateArgs>({
      query: ({ startDate, endDate }) =>
        `/seo/gsc/queries?start_date=${startDate}&end_date=${endDate}`,
      keepUnusedDataFor: 1800,
    }),

    // ── GET /api/seo/gsc/pages ────────────────────────────────────────────
    getGSCPages: builder.query<any, DateArgs>({
      query: ({ startDate, endDate }) =>
        `/seo/gsc/pages?start_date=${startDate}&end_date=${endDate}`,
      keepUnusedDataFor: 1800,
    }),

    // ── GET /api/seo/gsc/opportunities ────────────────────────────────────
    getGSCOpportunities: builder.query<any, DateArgs>({
      query: ({ startDate, endDate }) =>
        `/seo/gsc/opportunities?start_date=${startDate}&end_date=${endDate}`,
      keepUnusedDataFor: 1800,
    }),

    // ── GET /api/seo/gsc/audit ────────────────────────────────────────────
    // Full GSC Technical Audit — indexing, canonical, schema, crawl health,
    // sitemap, orphan pages, and CTR issues. 6-hour cache (matches backend TTL).
    getGSCAudit: builder.query<any, DateArgs>({
      query: ({ startDate, endDate, force, refreshKey, detail }) => {
        const qs = new URLSearchParams({
          start_date: startDate,
          end_date: endDate,
        });
        if (force) qs.set("force", "true");
        if (refreshKey) qs.set("_r", String(refreshKey));
        if (detail) qs.set("detail", "true");
        return `/seo/gsc/audit?${qs.toString()}`;
      },
      keepUnusedDataFor: 180, // 3 minutes — responsive to live database fetches
    }),

    // ── GET /api/seo/audit/runs ───────────────────────────────────────────
    // Short TTL — needs to be near-live so polling picks up run progress.
    // Components pass pollingInterval: 3000 when a run is active.
    getSEOSheetData: builder.query<any, SheetDataArgs | void>({
      query: (args) => {
        const params = (args || {}) as SheetDataArgs;
        const qs = new URLSearchParams();
        if (params.tab) qs.set("tab", params.tab);
        if (params.force) qs.set("force", "true");
        if (params.refreshKey) qs.set("_r", String(params.refreshKey));
        const tail = qs.toString();
        return `/seo/sheet-data${tail ? `?${tail}` : ""}`;
      },
      keepUnusedDataFor: 1800,
    }),

    getAuditRuns: builder.query<{ runs: AuditRun[] }, { limit?: number }>({
      query: ({ limit = 50 }) => `/seo/audit/runs?limit=${limit}`,
      keepUnusedDataFor: 30,   // 30 seconds — frequently refreshed when polling
    }),

    // ── GET /api/seo/audit/summary/{runId} ───────────────────────────────
    // Completed run data is immutable — cache for 1 hour.
    getAuditSummary: builder.query<AuditSummary, number>({
      query: (runId) => `/seo/audit/summary/${runId}`,
      keepUnusedDataFor: 3600,
    }),

    // ── GET /api/seo/audit/issues/{runId}?severity= ──────────────────────
    getAuditIssues: builder.query<
      { issues: AuditIssue[] },
      { runId: number; severity?: string }
    >({
      query: ({ runId, severity }) =>
        `/seo/audit/issues/${runId}${severity ? `?severity=${severity}` : ""}`,
      keepUnusedDataFor: 3600,
    }),

    // ── GET /api/seo/audit/pages/{runId} ─────────────────────────────────
    getAuditPages: builder.query<{ pages: AuditPage[] }, number>({
      query: (runId) => `/seo/audit/pages/${runId}`,
      keepUnusedDataFor: 3600,
    }),

    // ── POST /api/seo/sitemap/sync ──────────────────────────────────────────
    syncSitemap: builder.mutation<{ success: boolean; message: string; stats: any }, void>({
      query: () => ({ url: "/seo/sitemap/sync", method: "POST" }),
      invalidatesTags: [], // We don't auto-invalidate; component handles refresh
    }),

  }),
});

// ── Export typed hooks ────────────────────────────────────────────────────
export const {
  useGetSEOOverviewQuery,
  useGetSEOCollectionsQuery,
  useGetOrganicAuditQuery,
  useGetSEOSheetDataQuery,
  useGetAuditRunsQuery,
  useGetAuditSummaryQuery,
  useGetAuditIssuesQuery,
  useGetAuditPagesQuery,
  useGetGSCReportQuery,
  useGetGSCOverviewQuery,
  useGetGSCQueriesQuery,
  useGetGSCPagesQuery,
  useGetGSCOpportunitiesQuery,
  useGetGSCAuditQuery,
  useSyncSitemapMutation,
} = seoApi;
