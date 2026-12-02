/**
 * RTK Query API slice for the Ads section.
 *
 * Replaces the manual useRef Map caches in:
 *   - AdsPage.tsx            (overview)
 *   - AdsCampaignBreakdown   (campaign list + per-campaign breakdown)
 *   - AdsAuditTab            (audit result)
 *   - AdsInsightsTab         (AI insights)
 *
 * Benefits over manual useRef Map:
 *   - Cache survives component unmount/remount (lives in Redux store)
 *   - Automatic request deduplication (two components, one request)
 *   - Background refetch when window regains focus
 *   - isFetching state (show subtle indicator while old data shows)
 *   - refetch() for explicit force refresh
 *   - Redux DevTools visibility into all cache state
 *
 * Cache TTL: 3 minutes (keepUnusedDataFor: 180)
 * Auth:      Bearer token from localStorage (same as existing api.ts)
 */
import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import type {
  AdsOverviewData,
  AdsCampaignsList,
  AdsCampaignBreakdownData,
} from "../types/ads";

// ── Custom base query — mirrors auth logic from lib/api.ts ────────────────
const adsBaseQuery = fetchBaseQuery({
  baseUrl: "/api",
  prepareHeaders: (headers) => {
    const token = localStorage.getItem("tdo_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  },
  responseHandler: async (response) => {
    // Mirror the 401 redirect behaviour from lib/api.ts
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
interface DateArgs       { start: string; end: string }
interface CampaignArgs   { name: string; start: string; end: string }

// ── RTK Query API definition ──────────────────────────────────────────────
export const adsApi = createApi({
  reducerPath: "adsApi",

  baseQuery: adsBaseQuery,

  // Global cache TTL — 3 minutes per endpoint per arg set.
  // Data stays in the store for 3 minutes after the last subscriber unmounts.
  // On re-mount within 3 min: served instantly from store (0ms, no network call).
  keepUnusedDataFor: 180,

  // Silently re-fetch stale data when user switches back to the browser tab.
  // Old data still shows while the background fetch completes — no spinner.
  refetchOnFocus: true,

  endpoints: (builder) => ({

    // ── GET /api/ads/overview ─────────────────────────────────────────────
    getAdsOverview: builder.query<AdsOverviewData, DateArgs>({
      query: ({ start, end }) =>
        `/ads/overview?start=${start}&end=${end}`,
    }),

    // ── GET /api/ads/campaigns (list) ─────────────────────────────────────
    getAdsCampaigns: builder.query<AdsCampaignsList, DateArgs>({
      query: ({ start, end }) =>
        `/ads/campaigns?start=${start}&end=${end}`,
    }),

    // ── GET /api/ads/campaign (single campaign breakdown) ─────────────────
    getAdsCampaignBreakdown: builder.query<AdsCampaignBreakdownData, CampaignArgs>({
      query: ({ name, start, end }) =>
        `/ads/campaign?name=${encodeURIComponent(name)}&start=${start}&end=${end}`,
    }),

    // ── GET /api/ads/campaign-meta-hierarchy ─────────────────────────────
    getAdsCampaignMetaHierarchy: builder.query<any, CampaignArgs>({
      query: ({ name, start, end }) =>
        `/ads/campaign-meta-hierarchy?name=${encodeURIComponent(name)}&start=${start}&end=${end}`,
      keepUnusedDataFor: 300,
    }),

    // ── GET /api/ads/audit ────────────────────────────────────────────────
    getAdsAudit: builder.query<any, DateArgs>({
      query: ({ start, end }) =>
        `/ads/audit?start=${start}&end=${end}`,
      // Audit takes longer to compute — keep cache 5 min instead of global 3 min
      keepUnusedDataFor: 300,
    }),

    getConversionsLive: builder.query<any, { start: string; end: string; force?: boolean }>({
      query: ({ start, end, force }) =>
        `/ads/conversions-live?start=${start}&end=${end}${force ? "&force=true" : ""}`,
      keepUnusedDataFor: 300,
    }),

    getConversionOrders: builder.query<any, { start: string; end: string; force?: boolean }>({
      query: ({ start, end, force }) =>
        `/ads/conversion-orders?start=${start}&end=${end}${force ? "&force=true" : ""}`,
      keepUnusedDataFor: 300,
    }),

  }),
});

// ── Export typed hooks ────────────────────────────────────────────────────
export const {
  useGetAdsOverviewQuery,
  useLazyGetAdsOverviewQuery,
  useGetAdsCampaignsQuery,
  useGetAdsCampaignBreakdownQuery,
  useGetAdsCampaignMetaHierarchyQuery,
  useGetAdsAuditQuery,
  useGetConversionsLiveQuery,
  useGetConversionOrdersQuery,
} = adsApi;
