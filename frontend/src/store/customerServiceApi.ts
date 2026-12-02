/**
 * RTK Query API slice for Customer Service page.
 *
 * Replaces the manual useState + loadAll() pattern which had:
 *   - ZERO caching (every page visit fired 5 API calls)
 *   - Full-page blocking spinner until ALL 5 calls resolved (8-15 seconds)
 *   - Nothing rendered while waiting
 *
 * New behaviour:
 *   - Each section renders independently as its own call completes
 *   - Cache survives navigation — revisiting page is instant
 *   - Silent background refresh on tab focus
 *   - Skeleton placeholders instead of blank spinners
 *
 * Cache strategy:
 *   - Overview / Analytics / Categories: 55 min (Freshdesk syncs hourly)
 *   - Employees:  55 min
 *   - Tickets:    10 min (changes more often, smaller data)
 *   - AI Insights: 60 min (AI-generated, expensive)
 */
import { createApi, fetchBaseQuery, BaseQueryFn, FetchArgs, FetchBaseQueryError } from "@reduxjs/toolkit/query/react";

const rawCsBase = fetchBaseQuery({
  baseUrl: "/api",
  prepareHeaders: (headers) => {
    const token = localStorage.getItem("tdo_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  },
});

// Wrap with 401 redirect logic
const csBaseQuery: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> =
  async (args, api, extraOptions) => {
    const result = await rawCsBase(args, api, extraOptions);
    if (result.error && result.error.status === 401) {
      if (!window.location.pathname.includes("/login")) {
        localStorage.removeItem("tdo_token");
        localStorage.removeItem("tdo_user");
        window.location.href = "/login";
      }
    }
    return result;
  };

interface DaysArgs { days: number }
interface TicketsArgs {
  days: number;
  limit?: number;
  sort?: string;
  category?: string;
}

type TagType =
  | "CSOverview"
  | "CSEmployees"
  | "CSAnalytics"
  | "CSTickets"
  | "CSCategories"
  | "CSAiInsights";

export const customerServiceApi = createApi({
  reducerPath:       "customerServiceApi",
  baseQuery:         csBaseQuery,
  keepUnusedDataFor: 3300,   // global 55 min default — aligned with Freshdesk 1hr sync
  refetchOnFocus:    true,

  tagTypes: [
    "CSOverview", "CSEmployees", "CSAnalytics",
    "CSTickets", "CSCategories", "CSAiInsights",
  ] as TagType[],

  endpoints: (builder) => ({

    // ── Overview KPIs (tickets, response times, CSAT) ─────────
    getCsOverview: builder.query<any, DaysArgs>({
      query: ({ days }) => `/customer-service/overview?days=${days}`,
      keepUnusedDataFor: 3300,
      providesTags: [{ type: "CSOverview", id: "LIST" }],
    }),

    // ── Per-employee performance ──────────────────────────────
    getCsEmployees: builder.query<any, DaysArgs>({
      query: ({ days }) => `/customer-service/employees?days=${days}`,
      keepUnusedDataFor: 3300,
      providesTags: [{ type: "CSEmployees", id: "LIST" }],
    }),

    // ── Analytics (trends, peak hours, resolution charts) ─────
    getCsAnalytics: builder.query<any, DaysArgs>({
      query: ({ days }) => `/customer-service/analytics?days=${days}`,
      keepUnusedDataFor: 3300,
      providesTags: [{ type: "CSAnalytics", id: "LIST" }],
    }),

    // ── Ticket list (more volatile — 10 min cache) ────────────
    getCsTickets: builder.query<any, TicketsArgs>({
      query: ({ days, limit = 100, sort = "all", category }) => {
        const params = new URLSearchParams({
          days: String(days),
          limit: String(limit),
          sort,
        });
        if (category) params.set("category", category);
        return `/customer-service/tickets?${params.toString()}`;
      },
      keepUnusedDataFor: 600,   // 10 min — tickets change frequently
      providesTags: [{ type: "CSTickets", id: "LIST" }],
    }),

    // ── Ticket categories breakdown ───────────────────────────
    getCsCategories: builder.query<any, DaysArgs>({
      query: ({ days }) => `/customer-service/categories?days=${days}`,
      keepUnusedDataFor: 3300,
      providesTags: [{ type: "CSCategories", id: "LIST" }],
    }),

    // ── AI Insights (expensive OpenAI call — 60 min cache) ────
    getCsAiInsights: builder.query<any, DaysArgs>({
      query: ({ days }) => `/customer-service/ai-insights?days=${days}`,
      keepUnusedDataFor: 3600,   // 60 min — AI-generated, rarely changes
      providesTags: [{ type: "CSAiInsights", id: "LIST" }],
    }),

    // ── Estimate CSAT when Freshdesk CSAT not configured ──────
    estimateCsat: builder.query<any, DaysArgs>({
      query: ({ days }) => `/customer-service/estimate-csat?days=${days}`,
      keepUnusedDataFor: 3300,
    }),

  }),
});

export const {
  useGetCsOverviewQuery,
  useGetCsEmployeesQuery,
  useGetCsAnalyticsQuery,
  useGetCsTicketsQuery,
  useGetCsCategoriesQuery,
  useGetCsAiInsightsQuery,
  useLazyGetCsAiInsightsQuery,
  useEstimateCsatQuery,
} = customerServiceApi;
