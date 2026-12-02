/**
 * RTK Query API slice for Warehouse / Shipping page.
 *
 * Replaces the manual useEffect pattern which had:
 *   - ZERO caching — every visit/date change fired full refetch
 *   - Sequential calls (carrier waited for totals to finish — extra delay)
 *   - Full-page blocking spinner
 *
 * New behaviour:
 *   - Totals and carrier data fetch in parallel, each section renders independently
 *   - OOS tab loads only when first visited (lazy)
 *   - Cache survives navigation — revisiting page shows data instantly
 *
 * Cache strategy:
 *   - Shipping totals / carrier: 60 min (syncs from Google Sheets daily)
 *   - OOS: 60 min (ShipStation syncs nightly)
 */
import { createApi, fetchBaseQuery, BaseQueryFn, FetchArgs, FetchBaseQueryError } from "@reduxjs/toolkit/query/react";
import type { ShipStationIssuesResponse, OrderItemsResponse } from "../types";

const rawWarehouseBase = fetchBaseQuery({
  baseUrl: "/api",
  prepareHeaders: (headers) => {
    const token = localStorage.getItem("tdo_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  },
});

const warehouseBaseQuery: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> =
  async (args, api, extraOptions) => {
    const result = await rawWarehouseBase(args, api, extraOptions);
    if (result.error && result.error.status === 401) {
      if (!window.location.pathname.includes("/login")) {
        localStorage.removeItem("tdo_token");
        localStorage.removeItem("tdo_user");
        window.location.href = "/login";
      }
    }
    return result;
  };

interface DateArgs { start?: string; end?: string }
interface CarrierArgs {
  start?: string;
  end?: string;
  carrier?: string;
  limit?: number;
}
interface OosArgs {
  start_date?: string;
  end_date?: string;
  sort_by?: string;
  sort_dir?: string;
  status?: string;
}

export interface ShippingSummarySheet {
  needs_sync?: boolean;
  spreadsheet_id: string;
  sheet_title: string;
  sheet_gid: number;
  source_url: string;
  fetched_at: string;
  metrics: { label: string; value: string }[];
  tables: { title?: string; headers: string[]; rows: Record<string, string>[] }[];
  sections?: Array<
    | { type: "kpis"; title: string; metrics: { label: string; value: string }[] }
    | { type: "table"; title?: string; headers: string[]; rows: Record<string, string>[] }
  >;
  all_oos_items_sheet?: { title?: string; headers: string[]; rows: Record<string, string>[] } | null;
  loose_rows: string[][];
  raw_rows: string[][];
}

type TagType = "ShippingSummary" | "ShippingTotals" | "ShippingCarrier" | "ShippingOOS" | "ShipStationIssues";

export const warehouseApi = createApi({
  reducerPath:       "warehouseApi",
  baseQuery:         warehouseBaseQuery,
  keepUnusedDataFor: 3600,   // 60 min default — data syncs daily
  refetchOnFocus:    true,

  tagTypes: ["ShippingSummary", "ShippingTotals", "ShippingCarrier", "ShippingOOS", "ShipStationIssues"] as TagType[],

  endpoints: (builder) => ({

    getShippingSummary: builder.query<ShippingSummarySheet, void>({
      query: () => "/shipping/summary-sheet",
      keepUnusedDataFor: 3600,
      providesTags: [{ type: "ShippingSummary", id: "SHEET" }],
    }),

    // Only the explicit Sync Sheet action may contact the sheet source.
    syncShippingSummary: builder.mutation<ShippingSummarySheet, void>({
      query: () => "/shipping/summary-sheet?refresh=true",
    }),

    // ── Shipping daily totals ────────────────────────────────
    // Correct prefix is /api/shipping (no /warehouse/ prefix)
    getShippingTotals: builder.query<any, DateArgs>({
      query: ({ start, end }) => {
        const params = new URLSearchParams();
        if (start) params.set("start_date", start);
        if (end)   params.set("end_date", end);
        return `/shipping/totals?${params.toString()}`;
      },
      keepUnusedDataFor: 3600,
      providesTags: [{ type: "ShippingTotals", id: "LIST" }],
    }),

    // ── Carrier performance breakdown ─────────────────────────
    getShippingCarrier: builder.query<any, CarrierArgs>({
      query: ({ start, end, carrier, limit = 150 }) => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (start)   params.set("start_date", start);
        if (end)     params.set("end_date", end);
        if (carrier) params.set("carrier", carrier);
        return `/shipping/carrier?${params.toString()}`;
      },
      keepUnusedDataFor: 3600,
      providesTags: [{ type: "ShippingCarrier", id: "LIST" }],
    }),

    // ── OOS shipments (lazy — only loaded on OOS tab) ─────────
    getShippingOos: builder.query<any, OosArgs>({
      query: ({ start_date, end_date, sort_by = "created_at", sort_dir = "desc", status }) => {
        const params = new URLSearchParams({ sort_by, sort_dir, v: "2" });
        if (start_date) params.set("start_date", start_date);
        if (end_date)   params.set("end_date",   end_date);
        if (status && status !== "All") params.set("status", status);
        return `/shipping/oos-shipments?${params.toString()}`;
      },
      keepUnusedDataFor: 3600,
      providesTags: [{ type: "ShippingOOS", id: "LIST" }],
    }),

    // ── Sync mutation (Google Sheets → DB) ────────────────────
    syncShipping: builder.mutation<any, void>({
      query: () => ({ url: "/shipping/sync", method: "POST" }),
      invalidatesTags: [
        { type: "ShippingSummary", id: "SHEET" },
        { type: "ShippingTotals", id: "LIST" },
        { type: "ShippingCarrier", id: "LIST" },
      ],
    }),

    // ── OOS sync mutation (ShipStation → DB) ─────────────────
    syncOos: builder.mutation<any, void>({
      query: () => ({ url: "/shipping/sync-oos", method: "POST" }),
      invalidatesTags: [{ type: "ShippingOOS", id: "LIST" }],
    }),

    // ── Issues Overview ───────────────────────────────────────
    getIssuesOverview: builder.query<{
      total_issues: number;
      last_synced: string | null;
      oldest_issue_days: number;
      window: { days: number | null; start_date: string | null; end_date: string | null };
      by_type: { issue_type: string; count: number }[];
      by_bucket: { bucket: string; count: number }[];
      top_oos_skus: { sku: string; orders: number; diagnosis: string }[];
      critical_shipments: { order_number: string; issue_type: string; diagnosis: string; age_days: number }[];
      ai_recommendations: {
        recommendations: { action: string; urgency: string; impact: string; orders_affected: number; issue_type?: string; marketing_action?: string }[];
      } | null;
    }, { days?: number | null; startDate?: string; endDate?: string; includeAi?: boolean; refreshAi?: boolean }>({
      query: ({ days, startDate, endDate, includeAi = true, refreshAi } = {}) => {
        const qs = new URLSearchParams();
        if (days)      qs.set("days", String(days));
        if (startDate) qs.set("start_date", startDate);
        if (endDate)   qs.set("end_date", endDate);
        if (!includeAi) qs.set("include_ai", "false");
        if (refreshAi) qs.set("refresh_ai", "true");
        return `/shipping/issues-overview?${qs.toString()}`;
      },
      keepUnusedDataFor: 300,
    }),

    // ── ShipStation Issues Queue (from Google Sheet) ──────────
    // Lazy — only fetched when Issues Tracker tab is first visited.
    // Cache: 15 min (matches Redis TTL on backend).
    getShipStationIssues: builder.query<ShipStationIssuesResponse, void>({
      query: () => "/shipping/issues",
      keepUnusedDataFor: 900,
      providesTags: [{ type: "ShipStationIssues", id: "LIST" }],
    }),

    // ── Force-refresh Issues from sheet (clears Redis cache) ──
    refreshShipStationIssues: builder.mutation<any, void>({
      query: () => ({ url: "/shipping/issues/refresh", method: "POST" }),
      invalidatesTags: [{ type: "ShipStationIssues", id: "LIST" }],
    }),

    // ── Order items (Shopify enrichment) ─────────────────────
    // Fetched on-demand when user expands a row. Cached 1hr.
    getOrderItems: builder.query<OrderItemsResponse, string>({
      query: (orderNumber) => `/shipping/issues/${orderNumber}/items`,
      keepUnusedDataFor: 3600,
    }),

  }),
});

export const {
  useGetShippingSummaryQuery,
  useSyncShippingSummaryMutation,
  useGetShippingTotalsQuery,
  useGetShippingCarrierQuery,
  useGetShippingOosQuery,
  useSyncShippingMutation,
  useSyncOosMutation,
  useGetIssuesOverviewQuery,
  useGetShipStationIssuesQuery,
  useRefreshShipStationIssuesMutation,
  useGetOrderItemsQuery,
} = warehouseApi;
