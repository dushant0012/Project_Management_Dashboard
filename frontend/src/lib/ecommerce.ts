import { request } from "./api";

/** Sidebar group and access section shared by every Ecommerce Management dashboard. */
export const ECOMMERCE_SECTION_GROUP = "Ecommerce Management";
export const ECOMMERCE_SECTION = "ecommerce";
/** Fired on window whenever a dashboard is created, renamed or deleted so the sidebar refreshes. */
export const ECOMMERCE_CHANGED_EVENT = "tdo:ecommerce-dashboards-changed";

export const ecommerceDashboardPath = (key: string) => `/ecommerce-management/d/${encodeURIComponent(key)}`;

export interface EcommerceColumn { id: number; name: string }
export interface EcommerceRow { id: number; values: Record<string, string> }
export interface EcommerceDashboardSummary { key: string; label: string; built_in: boolean; created_at: string }
export interface EcommerceDashboard extends EcommerceDashboardSummary {
  columns: EcommerceColumn[];
  rows: EcommerceRow[];
}

const base = "/ecommerce/dashboards";
const at = (key: string) => `${base}/${encodeURIComponent(key)}`;
const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });

export const ecommerceApi = {
  list: () => request<EcommerceDashboardSummary[]>(base),
  get: (key: string) => request<EcommerceDashboard>(at(key)),
  create: (data: { label: string; fields?: string[]; initial_rows?: number; source_url?: string }) =>
    request<EcommerceDashboard>(base, json("POST", data)),
  rename: (key: string, label: string) => request<{ key: string; label: string }>(at(key), json("PATCH", { label })),
  remove: (key: string) => request<{ ok: boolean }>(at(key), { method: "DELETE" }),
  updateCells: (key: string, updates: { row_id: number; col_id: number; value: string }[]) =>
    request<{ ok: boolean; count: number }>(`${at(key)}/cells`, json("PUT", { updates })),
  addRows: (key: string, count = 1) => request<{ rows: EcommerceRow[] }>(`${at(key)}/rows`, json("POST", { count })),
  deleteRows: (key: string, rowIds: number[]) =>
    request<{ ok: boolean; deleted: number }>(`${at(key)}/rows/delete`, json("POST", { row_ids: rowIds })),
  addColumn: (key: string, name: string) => request<EcommerceColumn>(`${at(key)}/columns`, json("POST", { name })),
  renameColumn: (key: string, colId: number, name: string) =>
    request<EcommerceColumn>(`${at(key)}/columns/${colId}`, json("PATCH", { name })),
  deleteColumn: (key: string, colId: number) => request<{ ok: boolean }>(`${at(key)}/columns/${colId}`, { method: "DELETE" }),
  paste: (key: string, data: { start_row: number; start_col: number; block: string[][]; header_row?: boolean }) =>
    request<EcommerceDashboard>(`${at(key)}/paste`, json("POST", data)),
};

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "The request could not be completed. Please try again.";

/** Left edge for page-level overlays, so dialogs dim the page but never the sidebar. */
export function sidebarInset(): number {
  const nav = document.querySelector<HTMLElement>("[data-tdo-sidebar]");
  return nav ? Math.max(0, Math.round(nav.getBoundingClientRect().right)) : 0;
}
