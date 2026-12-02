import { request, type ApiRequestInit } from "../../../lib/api";
import type {
  ViktorListingQueueActivity,
  ViktorListingQueueActionType,
  ViktorListingQueuePage,
  ViktorListingQueueProduct,
  ViktorListingQueueSummary,
  ViktorListingQueueSyncResult,
  ViktorListingQueueSyncStatus,
  ViktorProviderUsage,
  ViktorListingQueueUsagePage,
} from "./types";

export const listingQueueApi = {
  products: (params: { page: number; per_page: number; search?: string; sort?: string }, options: ApiRequestInit = {}) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== "").map(([key, value]) => [key, String(value)]));
    return request<ViktorListingQueuePage<ViktorListingQueueProduct>>(`/viktor/listing-queue/products?${query}`, options);
  },
  activities: (params: { view: "inventory" | "listings" | "review" | "completed"; page: number; per_page: number; search?: string; period?: "all" | "day" | "week" | "month" | "year" }, options: ApiRequestInit = {}) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value != null && value !== "").map(([key, value]) => [key, String(value)]));
    return request<ViktorListingQueuePage<ViktorListingQueueActivity>>(`/viktor/listing-queue/activities?${query}`, options);
  },
  summary: (options: ApiRequestInit = {}) =>
    request<ViktorListingQueueSummary>("/viktor/listing-queue/summary", options),
  syncStatus: (options: ApiRequestInit = {}) =>
    request<ViktorListingQueueSyncStatus>("/viktor/listing-queue/sync-status", options),
  syncNow: () =>
    request<{ result: ViktorListingQueueSyncResult; status: ViktorListingQueueSyncStatus }>("/viktor/listing-queue/sync", {
      method: "POST",
    }),
  setAutoSync: (autoEnabled: boolean) =>
    request<ViktorListingQueueSyncStatus>("/viktor/listing-queue/sync-settings", {
      method: "PATCH",
      body: JSON.stringify({ auto_enabled: autoEnabled }),
    }),
  usage: (params: { page: number; per_page: number; search?: string }, options: ApiRequestInit = {}) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== "").map(([key, value]) => [key, String(value)]));
    return request<ViktorListingQueueUsagePage>(`/viktor/listing-queue/usage?${query}`, options);
  },
  providerUsage: (period: string, options: ApiRequestInit = {}) =>
    request<ViktorProviderUsage>(`/viktor/listing-queue/usage/provider?period=${encodeURIComponent(period)}`, options),
  createActivity: (data: {
    request_id: string;
    catalog_row_id: number;
    action_type: ViktorListingQueueActionType;
    storefronts: string[];
    instructions: string;
    approval_first: boolean;
  }) => request<{ activity: ViktorListingQueueActivity; created: boolean }>("/viktor/listing-queue/activities", {
    method: "POST",
    body: JSON.stringify(data),
  }),
  getActivity: (activityId: number, options: ApiRequestInit = {}) =>
    request<{ activity: ViktorListingQueueActivity }>(`/viktor/listing-queue/activities/${activityId}`, options),
  continueActivity: (activityId: number, message: string) =>
    request<{ activity: ViktorListingQueueActivity }>(`/viktor/listing-queue/activities/${activityId}/continue`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  cancelActivity: (activityId: number) =>
    request<{ activity: ViktorListingQueueActivity }>(`/viktor/listing-queue/activities/${activityId}/cancel`, {
      method: "POST",
    }),
  completeActivity: (activityId: number) =>
    request<{ activity: ViktorListingQueueActivity }>(`/viktor/listing-queue/activities/${activityId}/complete`, {
      method: "POST",
    }),
};
