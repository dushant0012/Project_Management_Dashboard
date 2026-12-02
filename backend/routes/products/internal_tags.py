# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

# -- Internal tags (local dashboard only) -------------------------------------

@router.get("/internal-tags")
def get_all_unique_internal_tags(user: dict = Depends(require_dashboard_feature("products", "can_feature_products_internal_tags"))):
    try:
        with get_db() as conn:
            rows = conn.execute(
                """
                SELECT tag
                FROM internal_product_tags
                GROUP BY LOWER(tag)
                ORDER BY COUNT(*) DESC, LOWER(tag) ASC
                """
            ).fetchall()
        return [r["tag"] for r in rows]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/internal-tags/{style_number}")
def get_internal_tags(style_number: str, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_internal_tags"))):
    try:
        with get_db() as conn:
            rows = conn.execute("SELECT tag FROM internal_product_tags WHERE style_number = ?", (style_number,)).fetchall()
        return [r["tag"] for r in rows]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/internal-tags")
def add_internal_tag(data: InternalTagAdd, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_internal_tags"))):
    tag = data.tag.strip()
    if not tag:
        raise HTTPException(status_code=400, detail="Tag cannot be empty")
    try:
        with get_db(write=True) as conn:
            conn.execute(
                "INSERT INTO internal_product_tags (style_number, tag) VALUES (?, ?) ON CONFLICT DO NOTHING",
                (data.style_number, tag)
            )
        cache_delete_pattern("products:*")
        cache_delete_pattern("global_search:query:*")
        return {"success": True, "message": "Internal tag added"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.delete("/internal-tags/{style_number}/{tag}")
def delete_internal_tag(style_number: str, tag: str, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_internal_tags"))):
    try:
        with get_db(write=True) as conn:
            conn.execute(
                "DELETE FROM internal_product_tags WHERE style_number = ? AND tag = ?",
                (style_number, tag)
            )
        cache_delete_pattern("products:*")
        cache_delete_pattern("global_search:query:*")
        return {"success": True, "message": "Internal tag deleted"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/internal-tags/bulk")
def bulk_internal_tag(data: InternalTagBulk, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_internal_tags"))):
    action = data.action.strip().lower()
    tag = data.tag.strip()
    if not tag:
        raise HTTPException(status_code=400, detail="Tag cannot be empty")
    if action not in ("add", "remove"):
        raise HTTPException(status_code=400, detail="Action must be 'add' or 'remove'")
    try:
        with get_db(write=True) as conn:
            if action == "add":
                conn.executemany(
                    "INSERT INTO internal_product_tags (style_number, tag) VALUES (?, ?) ON CONFLICT DO NOTHING",
                    [(style, tag) for style in data.style_numbers]
                )
            else:
                placeholders = ",".join(["?"] * len(data.style_numbers))
                conn.execute(
                    f"DELETE FROM internal_product_tags WHERE tag = ? AND style_number IN ({placeholders})",
                    [tag] + data.style_numbers
                )
        cache_delete_pattern("products:*")
        cache_delete_pattern("global_search:query:*")
        return {"success": True, "message": f"Bulk tag {action} completed"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
