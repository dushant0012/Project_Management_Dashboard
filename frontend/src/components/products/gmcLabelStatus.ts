import type { Product } from "../../types";

export function gmcLabelStatus(hasLabel: boolean, product: Partial<Product>, unavailable = false) {
  if (!hasLabel) return "missing-label";
  if (Number(product.gmc_error_count || 0) > 0 || Number(product.gmc_shopping_disapproved_count || 0) > 0 || Number(product.gmc_local_disapproved_count || 0) > 0) return "errors";
  if (unavailable || !Number(product.gmc_status_rows) || product.gmc_error_count == null) return "unknown";
  return "ready";
}
