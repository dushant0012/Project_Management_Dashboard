import { useStyleHubColumns } from "../stylehub/StyleHubColumnManager";

export type ProductFeedAuditColumnKey =
  | "id"
  | "main_category"
  | "subcategory"
  | "error_what_to_check"
  | "exact_tool_where_to_look"
  | "what_it_means_what_to_count"
  | "pass_criteria"
  | "priority"
  | "audit_completion"
  | "result_error_found"
  | "evidence_scope"
  | "recommended_fix_next_action"
  | "source_report"
  | "audit_date"
  | "access_needed_remaining_verification";

export const PRODUCT_FEED_AUDIT_COLUMNS: Array<{ key: ProductFeedAuditColumnKey; label: string; width: number; sortable?: boolean }> = [
  { key: "id", label: "ID", width: 90 },
  { key: "main_category", label: "Main Category", width: 150 },
  { key: "subcategory", label: "Subcategory", width: 160 },
  { key: "error_what_to_check", label: "Error / What to Check", width: 260 },
  { key: "exact_tool_where_to_look", label: "Exact Tool & Where to Look", width: 320 },
  { key: "what_it_means_what_to_count", label: "What It Means / What to Count", width: 300 },
  { key: "pass_criteria", label: "Pass Criteria", width: 260 },
  { key: "priority", label: "Priority", width: 120, sortable: true },
  { key: "audit_completion", label: "Audit completion", width: 170, sortable: true },
  { key: "result_error_found", label: "Result / error found", width: 190, sortable: true },
  { key: "evidence_scope", label: "Evidence / scope", width: 280 },
  { key: "recommended_fix_next_action", label: "Recommended fix / next action", width: 300 },
  { key: "source_report", label: "Source / report", width: 230 },
  { key: "audit_date", label: "Audit date", width: 150, sortable: true },
  { key: "access_needed_remaining_verification", label: "Access needed / remaining verification", width: 290 },
];

export function useProductFeedAuditColumns() {
  return useStyleHubColumns(PRODUCT_FEED_AUDIT_COLUMNS, "productFeedAudit.columns");
}

export type ProductFeedAuditColumnLayout = ReturnType<typeof useProductFeedAuditColumns>;
