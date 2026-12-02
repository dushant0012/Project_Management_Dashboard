"""Reversible W-List integration switches, independent of saved user grants."""
from fastapi import HTTPException

from config import settings


def sheet_tab_enabled(tab: str) -> bool:
    flags = {
        "wholesale_oos": "WLIST_WHOLESALE_OOS_ENABLED",
        "new_customer_leads": "WLIST_NEW_CUSTOMER_LEADS_ENABLED",
    }
    flag = flags.get(tab)
    return bool(getattr(settings, flag, False)) if flag else True


def require_sheet_tab(tab: str) -> None:
    if not sheet_tab_enabled(tab):
        raise HTTPException(status_code=503, detail="This W-List sheet integration is currently detached.")


def require_wholesale_oos() -> None:
    require_sheet_tab("wholesale_oos")


def require_new_customer_leads() -> None:
    require_sheet_tab("new_customer_leads")
