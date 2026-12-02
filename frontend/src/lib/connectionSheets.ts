/**
 * Connection Sheet views are intentionally parked; keep their components and
 * source maps so they can be restored without rebuilding the feature.
 * To restore them, enable this switch and the matching backend switch in
 * backend/services/connection_sheets.py, then reconnect required integrations.
 * Ordinary Connection / Connections tabs and operational data stay independent.
 */
export const CONNECTION_SHEETS_ENABLED = false;

/** Includes historical tab names and the nested views of Connection Sheet. */
export function isConnectionSheetTab(dashboardId: string, tabKey: string): boolean {
  if (tabKey === "connection_sheet" || tabKey === "connectionSheet") return true;
  if (tabKey === "connection" && ["dropship_checker", "shipping_cost_control", "return_analysis"].includes(dashboardId)) return true;
  if (["ads", "klaviyo", "security"].includes(dashboardId) && tabKey.startsWith("cs_")) return true;
  return dashboardId === "returns" && ["connection_returns", "connection_redo", "connection_manual", "connection_analysis"].includes(tabKey);
}

/** Permission parents must also be off, including for administrators. */
export function isConnectionSheetFeature(featureKey: string): boolean {
  return featureKey.endsWith("_connection_sheet") || featureKey === "can_feature_dropship_connection";
}
