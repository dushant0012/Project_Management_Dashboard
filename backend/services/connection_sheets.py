"""Reversible detachment of Connection Sheet views, independent of saved grants."""

from fastapi import HTTPException

# Connection Sheet views are parked. Keep their implementations and saved settings.
# To reconnect, enable this switch and its frontend counterpart in
# frontend/src/lib/connectionSheets.ts, then restart/rebuild both applications.
# Shared overview data and ordinary Connection/Connections tabs remain available.
CONNECTION_SHEETS_ENABLED = False


def connection_sheet_tab_enabled(dashboard_id: str, tab_key: str) -> bool:
    if CONNECTION_SHEETS_ENABLED:
        return True
    if tab_key in {"connection_sheet", "connectionSheet"}:
        return False
    if dashboard_id in {"dropship_checker", "shipping_cost_control", "return_analysis"} and tab_key == "connection":
        return False
    if dashboard_id in {"ads", "klaviyo", "security"} and tab_key.startswith("cs_"):
        return False
    if dashboard_id == "returns" and tab_key in {
        "connection_returns", "connection_redo", "connection_manual", "connection_analysis",
    }:
        return False
    return True


def require_connection_sheets() -> None:
    if not CONNECTION_SHEETS_ENABLED:
        raise HTTPException(status_code=503, detail="Connection Sheet views are currently detached.")


def require_connection_sheet_feature(feature_key: str) -> None:
    if not CONNECTION_SHEETS_ENABLED and (
        feature_key.endswith("_connection_sheet") or feature_key == "can_feature_dropship_connection"
    ):
        # Feature checks also participate in OR permissions for shared metadata.
        # A 403 lets those callers try Overview/Connections access next.
        raise HTTPException(status_code=403, detail="Connection Sheet views are currently detached.")
