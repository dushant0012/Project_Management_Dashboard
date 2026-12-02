from __future__ import annotations

from dataclasses import dataclass

from auth import check_section_access


@dataclass(frozen=True)
class DashboardSectionRegistration:
    dashboard_id: str
    section_key: str
    access_sections: tuple[str, ...]
    customization_policy: str = "edit"
    scoped_sheet_connections: bool = False


DASHBOARD_SECTION_REGISTRY: dict[str, DashboardSectionRegistration] = {
    "returns": DashboardSectionRegistration(
        dashboard_id="returns",
        section_key="returns",
        access_sections=("returns",),
        customization_policy="edit",
        scoped_sheet_connections=True,
    ),
    "shipping_cost_control": DashboardSectionRegistration(
        dashboard_id="shipping_cost_control",
        section_key="shipping-cost-control",
        access_sections=("warehouse", "product_errors"),
        customization_policy="admin",
        scoped_sheet_connections=False,
    ),
    "product_errors": DashboardSectionRegistration(
        dashboard_id="product_errors",
        section_key="product-errors",
        access_sections=("product_errors",),
        customization_policy="edit",
        scoped_sheet_connections=True,
    ),
    "audit": DashboardSectionRegistration(
        dashboard_id="audit",
        section_key="audit",
        access_sections=("audit",),
        customization_policy="edit",
        scoped_sheet_connections=True,
    ),
    "dispatch_board": DashboardSectionRegistration(
        dashboard_id="dispatch_board",
        section_key="dispatch-board",
        access_sections=("dispatch_board",),
        customization_policy="edit",
    ),
}


def dashboard_section(dashboard_id: str) -> DashboardSectionRegistration | None:
    return DASHBOARD_SECTION_REGISTRY.get(dashboard_id)


def can_view_dashboard(user: dict, registration: DashboardSectionRegistration) -> bool:
    if str(user.get("role") or "").lower() == "admin":
        return True
    return any(check_section_access(user, section) for section in registration.access_sections)


def can_customize_dashboard(user: dict, registration: DashboardSectionRegistration) -> bool:
    if str(user.get("role") or "").lower() == "admin":
        return True
    if registration.customization_policy == "view":
        return can_view_dashboard(user, registration)
    if registration.customization_policy == "edit":
        return any(check_section_access(user, section, need_edit=True) for section in registration.access_sections)
    return False


def can_manage_sheet_connections(user: dict, registration: DashboardSectionRegistration) -> bool:
    return registration.scoped_sheet_connections and can_view_dashboard(user, registration)
