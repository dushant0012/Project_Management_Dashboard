import { styleHubRequest } from "./stylehubApi";

export interface StyleHubNamedOption {
  id: number | null;
  name: string;
  usage_count: number;
  removable: boolean;
}
export interface StyleHubColumnOption { id: number; value: string }
export interface StyleHubCustomColumn {
  id: number;
  key: string;
  label: string;
  col_type: "dropdown" | "text" | "date";
  sort_order: number;
  options: StyleHubColumnOption[];
}
const json = (method: string, body?: unknown) => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export const styleHubMetadataApi = {
  vendors: (styleId: string, fresh = false) => styleHubRequest<{ vendors: string[]; options: StyleHubNamedOption[] }>(`/styles/${encodeURIComponent(styleId)}/vendors`, fresh ? { cacheMs: 0 } : {}),
  customTypes: (fresh = false) => styleHubRequest<{ types: StyleHubNamedOption[] }>("/custom-asset-types", fresh ? { cacheMs: 0 } : {}),
  addOption: (kind: "vendors" | "asset-types", name: string) => styleHubRequest<StyleHubNamedOption>(`/custom-${kind}`, json("POST", { name })),
  deleteOption: (kind: "vendors" | "asset-types", id: number) => styleHubRequest<void>(`/custom-${kind}/${id}?confirm=true`, json("DELETE")),
  listColumns: (fresh = false) => styleHubRequest<{ columns: StyleHubCustomColumn[] }>("/custom-columns", fresh ? { cacheMs: 0 } : {}),
  addColumn: (label: string, col_type: StyleHubCustomColumn["col_type"]) => styleHubRequest<StyleHubCustomColumn>("/custom-columns", json("POST", { label, col_type })),
  renameColumn: (id: number, label: string) => styleHubRequest<StyleHubCustomColumn>(`/custom-columns/${id}`, json("PUT", { label })),
  archiveColumn: (id: number) => styleHubRequest<void>(`/custom-columns/${id}`, json("DELETE")),
  columnOptions: (id: number) => styleHubRequest<{ options: StyleHubColumnOption[] }>(`/custom-columns/${id}/options`),
  addColumnOption: (id: number, value: string) => styleHubRequest<StyleHubColumnOption>(`/custom-columns/${id}/options`, json("POST", { value })),
  deleteColumnOption: (id: number, optionId: number) => styleHubRequest<void>(`/custom-columns/${id}/options/${optionId}`, json("DELETE")),
  saveColumnValue: (assetId: string, columnId: number, value: string) => styleHubRequest<{ customColumns: Record<string, string> }>(`/assets/${encodeURIComponent(assetId)}/custom-columns/${columnId}`, json("PUT", { value })),
};
