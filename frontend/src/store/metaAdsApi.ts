import { createApi, fetchBaseQuery, retry } from "@reduxjs/toolkit/query/react";

export const metaReportTag = ({ start, end }: { start?: string; end?: string }) =>
  ({ type: "MetaReport" as const, id: `${start || ""}:${end || ""}` });
const reportTags = (_result: unknown, _error: unknown, args: { start?: string; end?: string }) => [metaReportTag(args)];

const metaBaseQuery = fetchBaseQuery({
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
      return err;
    }
    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: response.statusText }));
      // fetchBaseQuery adds the error wrapper for non-2xx responses.
      // Return the body directly so callers can read error.data.detail.
      return err;
    }
    return response.json();
  },
});

export const metaAdsApi = createApi({
  reducerPath: "metaAdsApi",
  baseQuery: retry(metaBaseQuery, { maxRetries: 0 }),
  tagTypes: ["MetaReport"],
  // Switching date presets should reuse results, even after a slow report finishes.
  keepUnusedDataFor: 1800,
  refetchOnMountOrArgChange: 300,
  refetchOnFocus: true,
  endpoints: (builder) => ({
    getMetaOverview: builder.query<any, { start?: string; end?: string }>({
      providesTags: reportTags,
      query: ({ start, end }) => ({
        url: "/ads/meta/overview",
        params: { start, end },
      }),
    }),
    getMetaTrend: builder.query<any, { start?: string; end?: string }>({
      providesTags: reportTags,
      query: ({ start, end }) => ({
        url: "/ads/meta/trend",
        params: { start, end },
      }),
    }),
    getMetaBreakdowns: builder.query<any, { start?: string; end?: string }>({
      providesTags: reportTags,
      query: ({ start, end }) => ({
        url: "/ads/meta/breakdowns",
        params: { start, end },
      }),
    }),
    getMetaAudit: builder.query<any, { start?: string; end?: string }>({
      query: ({ start, end }) => ({
        url: "/ads/meta/audit",
        params: { start, end },
      }),
    }),
    getMetaAdsView: builder.query<any, { start?: string; end?: string }>({
      query: ({ start, end }) => ({
        url: "/ads/meta/ads-view",
        params: { start, end },
      }),
    }),
    getMetaJourney: builder.query<any, { start?: string; end?: string }>({
      query: ({ start, end }) => ({
        url: "/ads/meta/journey",
        params: { start, end },
      }),
    }),
    getMetaCampaignIssues: builder.query<any, { start?: string; end?: string }>({
      query: ({ start, end }) => ({
        url: "/ads/meta/campaign-issues",
        params: { start, end },
      }),
      keepUnusedDataFor: 300,
    }),
    getMetaGallery: builder.query<any, { start?: string; end?: string; summary?: boolean }>({
      providesTags: reportTags,
      query: ({ start, end, summary }) => ({
        url: "/ads/meta/gallery",
        params: { start, end, summary },
      }),
    }),
    getMetaPlacements: builder.query<any, { start?: string; end?: string }>({
      providesTags: reportTags,
      query: ({ start, end }) => ({ url: "/ads/meta/placements", params: { start, end } }),
      extraOptions: {
        retryCondition: (error, _args, { attempt }) => attempt <= 2 && (
          error.status === "FETCH_ERROR" || error.status === "TIMEOUT_ERROR" ||
          (typeof error.status === "number" && error.status >= 500)
        ),
      },
    }),
    getMetaOrganic: builder.query<any, { platform: string; start?: string; end?: string }>({
      query: ({ platform, start, end }) => ({
        url: "/ads/meta/organic",
        params: { platform, start, end },
      }),
    }),
    getMetaAccountInsights: builder.query<any, { platform: string }>({
      query: ({ platform }) => ({
        url: "/ads/meta/account-insights",
        params: { platform },
      }),
    }),
    getMetaLeadgen: builder.query<any, void>({
      query: () => ({
        url: "/ads/meta/leadgen",
      }),
    }),
    getMetaAdPreview: builder.query<any, { adId: string; adFormat?: string }>({
      query: ({ adId, adFormat = "DESKTOP_FEED_STANDARD" }) => ({
        url: `/ads/meta/ads/${encodeURIComponent(adId)}/preview`,
        params: { ad_format: adFormat },
      }),
      keepUnusedDataFor: 300,
    }),
    getMetaCampaignAdsets: builder.query<any, void>({
      query: () => ({
        url: "/ads/meta/campaign-adsets",
      }),
      keepUnusedDataFor: 300,
    }),
    getMetaLocalMedia: builder.query<any, void>({
      query: () => ({
        url: "/ads/meta/local-media",
      }),
      keepUnusedDataFor: 60,
    }),
    getMetaProductSelector: builder.query<any, { search?: string; limit?: number }>({
      query: ({ search = "", limit = 30 }) => ({
        url: "/ads/meta/product-selector",
        params: { search, limit },
      }),
      keepUnusedDataFor: 60,
    }),
    createMetaPaidAd: builder.mutation<any, {
      adset_id: string;
      ad_name: string;
      media_source: string;
      media_id: number;
      destination_url: string;
      caption: string;
      product_style?: string;
    }>({
      query: (body) => ({
        url: "/ads/meta/create-paid-ad",
        method: "POST",
        body,
      }),
    }),
    activateMetaAd: builder.mutation<any, string>({
      query: (adId) => ({
        url: `/ads/meta/ads/${encodeURIComponent(adId)}/activate`,
        method: "POST",
      }),
    }),
  }),
});

export const {
  useGetMetaOverviewQuery,
  useGetMetaTrendQuery,
  useGetMetaBreakdownsQuery,
  useGetMetaAuditQuery,
  useGetMetaAdsViewQuery,
  useGetMetaJourneyQuery,
  useGetMetaCampaignIssuesQuery,
  useGetMetaGalleryQuery,
  useGetMetaPlacementsQuery,
  useGetMetaOrganicQuery,
  useGetMetaAccountInsightsQuery,
  useGetMetaLeadgenQuery,
  useLazyGetMetaAdPreviewQuery,
  useGetMetaCampaignAdsetsQuery,
  useGetMetaLocalMediaQuery,
  useGetMetaProductSelectorQuery,
  useCreateMetaPaidAdMutation,
  useActivateMetaAdMutation,
} = metaAdsApi;
