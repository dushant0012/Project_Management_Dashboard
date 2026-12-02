# Part of routes.products. Loaded in order by routes/products/__init__.py.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")


@router.post("/listing-checks")
def get_product_listing_checks(payload: dict = Body(...), user: dict = Depends(_require_product_table)):
    if not _has_products_issues_access(user):
        raise HTTPException(status_code=403, detail="Products Sync access required")
    styles = payload.get("styles")
    if (not isinstance(styles, list) or not 1 <= len(styles) <= 100
            or any(not isinstance(s, str) or not s.strip() or len(s) > 100 for s in styles)
            or not isinstance(payload.get("refresh", False), bool)):
        raise HTTPException(status_code=400, detail="Provide between 1 and 100 style numbers and an optional refresh boolean")
    from services.product_listing_checks import request_checks
    try:
        return request_checks(list(dict.fromkeys(s.strip() for s in styles)), payload.get("refresh", False))
    except sqlite3.OperationalError as exc:
        if "locked" not in str(exc).lower() and "busy" not in str(exc).lower():
            raise
        raise HTTPException(status_code=503, detail="Listing checks are temporarily busy. Retrying shortly.", headers={"Retry-After": "2"}) from None
