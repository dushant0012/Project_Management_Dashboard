/**
 * RTK Query API slice for the Klaviyo / Email section.
 *
 * Replaces the manual useState + loadData() + loadMessages() pattern
 * in KlaviyoPage.tsx — which had ZERO caching (every date switch or
 * search keystroke fired a full network round-trip).
 *
 * Cache strategy:
 *   - Totals:          5 min  (historical, rarely changes)
 *   - Recommendations: 10 min (AI-generated, expensive to create)
 *   - Messages:        3 min  (search-aware cache key)
 *
 * Tag invalidation:
 *   syncKlaviyo mutation invalidates all three caches on success,
 *   triggering automatic refetch — replaces manual `await loadData()`.
 *
 * currentData vs data:
 *   All hooks expose currentData so switching date presets shows a
 *   loading state instead of stale old-date data.
 */
import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import type {
  KlaviyoDailyTotal,
  KlaviyoMessagePerformance,
  KlaviyoRecommendation,
  KlaviyoCustomerIntelligence,
  KlaviyoAccountUsage,
} from "../types";

// ── Auth base query ───────────────────────────────────────────────────────
const klaviyoBaseQuery = fetchBaseQuery({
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
interface DateArgs { start?: string; end?: string; refresh?: boolean }
interface MessagesArgs {
  start?:   string;
  end?:     string;
  type?:    string;   // "Campaign" | "Flow" | undefined (= All)
  search?:  string;
  limit?:   number;
}

// ── Tag types for cache invalidation ─────────────────────────────────────
type TagType = "KlaviyoTotals" | "KlaviyoMessages" | "KlaviyoRecs" | "KlaviyoCustomerIntel" | "KlaviyoExceptions" | "KlaviyoAccountUsage";

export const klaviyoApi = createApi({
  reducerPath:       "klaviyoApi",
  baseQuery:         klaviyoBaseQuery,
  keepUnusedDataFor: 180,     // global 3-min default
  refetchOnFocus:    true,

  // Tags allow the mutation to invalidate specific caches
  tagTypes: ["KlaviyoTotals", "KlaviyoMessages", "KlaviyoRecs", "KlaviyoCustomerIntel", "KlaviyoExceptions", "KlaviyoAccountUsage"] as TagType[],

  endpoints: (builder) => ({

    // ── GET /api/klaviyo/totals ───────────────────────────────────────────
    // Historical daily KPI rows — purely read, stable data once written.
    getKlaviyoTotals: builder.query<KlaviyoDailyTotal[], DateArgs>({
      query: ({ start, end, refresh }) => {
        const qs = new URLSearchParams();
        if (start) qs.set("start_date", start);
        if (end)   qs.set("end_date", end);
        if (refresh) qs.set("refresh", "true");
        return `/klaviyo/totals?${qs.toString()}`;
      },
      keepUnusedDataFor: 300,   // 5 minutes
      providesTags:      [{ type: "KlaviyoTotals", id: "LIST" }],
      async onQueryStarted({ start, end, refresh }, { dispatch, queryFulfilled }) {
        if (!refresh) return;
        try {
          const { data } = await queryFulfilled;
          dispatch(klaviyoApi.util.upsertQueryData("getKlaviyoTotals", { start, end }, data));
        } catch { /* Revoked or unsuccessful refreshes leave the prior cache intact. */ }
      },
    }),

    // ── GET /api/klaviyo/recommendations ─────────────────────────────────
    // AI-generated email optimization recommendations.
    getKlaviyoRecommendations: builder.query<KlaviyoRecommendation[], DateArgs>({
      query: ({ start, end }) => {
        const qs = new URLSearchParams();
        if (start) qs.set("start_date", start);
        if (end)   qs.set("end_date", end);
        return `/klaviyo/recommendations?${qs.toString()}`;
      },
      keepUnusedDataFor: 600,   // 10 minutes — AI-generated, rarely changes
      providesTags:      [{ type: "KlaviyoRecs", id: "LIST" }],
    }),

    // ── GET /api/klaviyo/messages ─────────────────────────────────────────
    // Per-message performance table — search + filter aware cache key.
    // RTK Query deduplicates rapid search keystrokes automatically
    // (replaces the manual 300ms debounce setTimeout).
    getKlaviyoMessages: builder.query<KlaviyoMessagePerformance[], MessagesArgs>({
      query: ({ start, end, type, search, limit = 1000 }) => {
        const params: Record<string, string> = {};
        if (start)  params.start_date    = start;
        if (end)    params.end_date      = end;
        if (type && type !== "All") params.message_type = type;
        if (search) params.search        = search;
        params.limit = String(limit);
        return `/klaviyo/messages?${new URLSearchParams(params).toString()}`;
      },
      keepUnusedDataFor: 180,   // 3 minutes
      providesTags:      [{ type: "KlaviyoMessages", id: "LIST" }],
    }),

    getKlaviyoCustomerIntelligence: builder.query<KlaviyoCustomerIntelligence, DateArgs>({
      query: ({ start, end }) => {
        const qs = new URLSearchParams();
        if (start) qs.set("start_date", start);
        if (end)   qs.set("end_date", end);
        qs.set("include_ai", "true");
        return `/klaviyo/customer-intelligence?${qs.toString()}`;
      },
      keepUnusedDataFor: 1800,
      providesTags: [{ type: "KlaviyoCustomerIntel", id: "LIST" }],
    }),

    getKlaviyoExceptions: builder.query<Record<string, { headers: string[], rows: Record<string, string>[], error?: string }>, void>({
      query: () => `/klaviyo/exceptions`,
      keepUnusedDataFor: 600,
      providesTags: [{ type: "KlaviyoExceptions", id: "LIST" }],
    }),

    // ── GET /api/klaviyo/account-usage ────────────────────────────────────
    // Live Klaviyo account + billing-usage snapshot (plan caps, usage left,
    // billing period, account details) PLUS derived usage for the selected date
    // window. Passing { start, end } keeps the "Klaviyo" tab in sync with the
    // dashboard's top date filter. Backend caches the live-API part ~2 min; the
    // derived/period figures are always recomputed for the requested window.
    getKlaviyoAccountUsage: builder.query<KlaviyoAccountUsage, DateArgs>({
      query: ({ start, end }) => {
        const qs = new URLSearchParams();
        if (start) qs.set("start_date", start);
        if (end)   qs.set("end_date", end);
        const s = qs.toString();
        return `/klaviyo/account-usage${s ? `?${s}` : ""}`;
      },
      keepUnusedDataFor: 120,
      providesTags: [{ type: "KlaviyoAccountUsage", id: "LIST" }],
    }),
    // Note: consumers pass { pollingInterval } at the hook site so the
    // "Klaviyo" tab stays continuously in sync while it is open.

    // ── Force-refresh account usage ───────────────────────────────────────
    // The plain Refresh used to feel "stuck": refetch re-requested the same URL
    // and the backend served its short-lived in-process cache, so nothing
    // visibly changed. This mutation hits ?refresh=true to BUST the backend
    // cache, then invalidates the query tag so the display hook re-pulls the
    // now-fresh figures. This is what the Refresh button calls.
    refreshKlaviyoAccountUsage: builder.mutation<KlaviyoAccountUsage, DateArgs>({
      query: ({ start, end }) => {
        const qs = new URLSearchParams({ refresh: "true" });
        if (start) qs.set("start_date", start);
        if (end)   qs.set("end_date", end);
        return { url: `/klaviyo/account-usage?${qs.toString()}`, method: "GET" };
      },
      invalidatesTags: [{ type: "KlaviyoAccountUsage", id: "LIST" }],
    }),

    // ── POST /api/klaviyo/sync ────────────────────────────────────────────
    // Mutation — pulls fresh data from Klaviyo API into SQLite.
    // On success: invalidates ALL three caches → triggers automatic refetch
    // (replaces manual `await loadData()` call after sync).
    syncKlaviyo: builder.mutation<{ success: boolean; counts: Record<string, number> }, void>({
      query: () => ({ url: "/klaviyo/sync?force_full=true&lookback_days=90", method: "POST" }),
      // Bust all Klaviyo caches so fresh data shows automatically
      invalidatesTags: [
        { type: "KlaviyoTotals",   id: "LIST" },
        { type: "KlaviyoMessages", id: "LIST" },
        { type: "KlaviyoRecs",     id: "LIST" },
        { type: "KlaviyoCustomerIntel", id: "LIST" },
        { type: "KlaviyoExceptions", id: "LIST" },
      ],
    }),

  }),
});

// ── Export typed hooks ────────────────────────────────────────────────────
export const {
  useGetKlaviyoTotalsQuery,
  useLazyGetKlaviyoTotalsQuery,
  useGetKlaviyoRecommendationsQuery,
  useGetKlaviyoMessagesQuery,
  useGetKlaviyoCustomerIntelligenceQuery,
  useGetKlaviyoExceptionsQuery,
  useGetKlaviyoAccountUsageQuery,
  useRefreshKlaviyoAccountUsageMutation,
  useSyncKlaviyoMutation,
} = klaviyoApi;
