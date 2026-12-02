export type VendorWorkflowStatus = "checked" | "gaps" | "not_checked" | "not_configured" | "unavailable";

export function getVendorWorkflowStatus({
  sourceConfigured,
  tracked,
  gapCount,
  unavailable,
}: {
  sourceConfigured: boolean;
  tracked: boolean;
  gapCount: number;
  unavailable: boolean;
}): VendorWorkflowStatus {
  if (unavailable) return "unavailable";
  if (!sourceConfigured) return "not_configured";
  if (gapCount > 0) return "gaps";
  return tracked ? "checked" : "not_checked";
}
