# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

@router.post("/todos")
def add_todo(data: TodoCreate, user: dict = Depends(require_section("products", need_edit=True))):
    with get_db(write=True) as conn:
        conn.execute(
            "INSERT INTO product_todos (style_number, product_url, text, created_by) VALUES (?, ?, ?, ?)",
            (data.style_number, data.product_url, data.text, data.created_by or user.get("email")),
        )
        tid = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
    return {"id": tid, "success": True}


@router.get("/todos")
def get_all_todos(user: dict = Depends(require_section("products"))):
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM product_todos ORDER BY completed, created_at DESC").fetchall()
    result: dict[str, list] = {}
    for r in rows:
        sn = r["style_number"]
        if sn not in result:
            result[sn] = []
        result[sn].append(dict(r))
    return result


@router.put("/todos/{todo_id}/toggle")
def toggle_todo(todo_id: int, user: dict = Depends(require_section("products", need_edit=True))):
    with get_db(write=True) as conn:
        todo = conn.execute("SELECT * FROM product_todos WHERE id = ?", (todo_id,)).fetchone()
        if not todo:
            raise HTTPException(status_code=404, detail="Todo not found")
        new_completed = 0 if todo["completed"] else 1
        completed_at = datetime.now().isoformat() if new_completed else None
        conn.execute(
            "UPDATE product_todos SET completed = ?, completed_at = ? WHERE id = ?",
            (new_completed, completed_at, todo_id),
        )
    return {"success": True}


@router.delete("/todos/{todo_id}")
def delete_todo(todo_id: int, user: dict = Depends(require_section("products", need_edit=True))):
    with get_db(write=True) as conn:
        conn.execute("DELETE FROM product_todos WHERE id = ?", (todo_id,))
    return {"success": True}


# ── Sheet approval update ───────────────────────────────────────────────────

@router.put("/approval")
def update_approval(data: SheetApprovalUpdate, user: dict = Depends(require_section("products", need_edit=True))):
    """Update approval status in DB."""
    with get_db(write=True) as conn:
        conn.execute(
            "UPDATE product_cache SET frank_approval = ? WHERE style_number = ?",
            (data.approval, data.style_number),
        )
    return {"success": True, "sheet_sync": "skipped (using data.db)"}


# â”€â”€ Shopify push (immediate) â€” NOW MULTI-STORE â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
