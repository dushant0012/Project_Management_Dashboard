/**
 * RTK Query API slice for the Content page.
 * Replaces manual useEffect + loadData() pattern.
 * Cache survives navigation — revisiting is instant.
 */
import { createApi, fetchBaseQuery, BaseQueryFn, FetchArgs, FetchBaseQueryError } from "@reduxjs/toolkit/query/react";

const rawBase = fetchBaseQuery({
  baseUrl: "/api",
  prepareHeaders: (headers) => {
    const token = localStorage.getItem("tdo_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  },
});

const contentBaseQuery: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> =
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

interface BlogAnalyticsArgs {
  days?: number;
  top?: number;
}

export const contentApi = createApi({
  reducerPath: "contentApi",
  baseQuery: contentBaseQuery,
  keepUnusedDataFor: 300,
  refetchOnFocus: true,

  endpoints: (builder) => ({

    getContentDashboard: builder.query<any, void>({
      query: () => "/content/dashboard-data",
      keepUnusedDataFor: 600,
    }),

    getTopBlogs: builder.query<any, BlogAnalyticsArgs>({
      query: ({ days = 30, top = 5 }) =>
        `/analytics/top-blogs?days=${days}&limit=${top}`,
      keepUnusedDataFor: 900,
    }),

    getBlogInsights: builder.query<any, BlogAnalyticsArgs>({
      query: ({ days = 30, top = 5 }) =>
        `/analytics/blog-insights?days=${days}&top=${top}`,
      keepUnusedDataFor: 900,
    }),

    getBlogSnapshot: builder.query<any, BlogAnalyticsArgs>({
      query: ({ days = 30, top = 5 }) =>
        `/analytics/blog-snapshot?days=${days}&top=${top}`,
      keepUnusedDataFor: 900,
    }),

  }),
});

export const {
  useGetContentDashboardQuery,
  useGetTopBlogsQuery,
  useGetBlogInsightsQuery,
  useGetBlogSnapshotQuery,
} = contentApi;
