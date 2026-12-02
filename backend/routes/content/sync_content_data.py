# Loaded with the other parts of this package. Names defined above are shared.


@router.post("/data/sync")
async def sync_content_data(
    bg: BackgroundTasks,
    user: dict = Depends(require_section("content", need_edit=True)),
):
    """Pull the Work tab live from Google Sheets, UPSERT into content_data,
    and auto-queue AI reviews for any new Changed/Posted rows. Idempotent —
    safe to call repeatedly; existing completed reviews are skipped."""
    try:
        from services.content_import import sync_content_from_sheet
        from database import background_sync_context

        with background_sync_context():
            result = sync_content_from_sheet(
                settings.CONTENT_SHEET_ID,
                settings.CONTENT_SHEET_TAB,
            )
        auto_queued = result.pop("auto_queued", [])
        for item in auto_queued:
            cid = item["id"]
            _mark_pending(cid)
            queue_review(cid)
        # Date breakdown so the API caller can see which dates' content got queued.
        from collections import Counter
        queued_by_date = dict(Counter(item.get("date") or "(no date)" for item in auto_queued))
        _content_cache_delete("content:data:v4:*")
        _content_cache_delete("content:data:v5:*")
        _content_cache_delete("content:daily_quota:v1:*")
        _content_cache_delete("content:daily_quota:v2:*")
        _content_cache_delete("content:daily_quota:v3:*")
        return {
            "success": True,
            "sheet_id": settings.CONTENT_SHEET_ID,
            "tab": settings.CONTENT_SHEET_TAB,
            "auto_queued": len(auto_queued),
            "auto_queued_by_date": queued_by_date,
            "auto_queued_items": auto_queued,  # full {id, date, type} list
            **result,
        }
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Sheet sync failed: {e}")


@router.post("/reviews/auto-backfill")
def auto_backfill_reviews(
    bg: BackgroundTasks,
    user: dict = Depends(require_section("content", need_edit=True)),
):
    """Queue AI reviews for every Changed/Posted content_data row that doesn't
    have a completed review yet. Safe to call multiple times — completed
    reviews are skipped. Failed reviews ARE retried."""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT cd.id
            FROM content_data cd
            LEFT JOIN content_reviews cr ON cr.content_id = cd.id
            WHERE cd.status IN ('Changed', 'Posted')
              AND (cr.status IS NULL OR cr.status != 'completed')
            """
        ).fetchall()
    ids = [r["id"] for r in rows]
    for cid in ids:
        _mark_pending(cid)
        queue_review(cid)
    return {"queued": len(ids), "content_ids": ids}


@router.post("/reviews/backfill-ai-human")
def backfill_ai_human_detection(
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    overwrite: bool = Query(False, description="Re-detect rows even when ai_human already has a value"),
    user: dict = Depends(require_section("content", need_edit=True)),
):
    """Run AI/Human detection on every content_data row that has a completed
    review but NULL ai_human. This is a lightweight call per row (~100 tokens,
    ~$0.001) — far cheaper than a full re-review. Only runs the detection, not
    a full review. For rows without a fetchable URL, sets ai_human to 'Unknown'."""
    from config import settings
    from database import get_db
    from services.ai_review import fetch_page_content
    from services.ai_review import _extract_json_object
    from services.llm_fallback import chat_completion_with_fallback, is_llm_configured
    import json

    if not is_llm_configured():
        return {"error": "OPENAI_API_KEY and DEEPSEEK_API_KEY not set"}

    where = []
    args: list[object] = []
    if date_from:
        where.append("date(cd.date) >= date(?)")
        args.append(date_from)
    if date_to:
        where.append("date(cd.date) <= date(?)")
        args.append(date_to)
    if not overwrite:
        where.append("(cd.ai_human IS NULL OR cd.ai_human = '')")

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT cd.id, cd.live_url, cd.type
            FROM content_data cd
            {where_sql}
            ORDER BY date(cd.date) DESC, cd.id DESC
            """,
            args,
        ).fetchall()

    results = {"total": len(rows), "detected": 0, "unknown": 0, "failed": 0, "skipped": 0}

    for r in rows:
        content_id = r["id"]
        live_url = (r["live_url"] or "").strip()
        content_type = r["type"]

        try:
            fetched = fetch_page_content(live_url, content_type=content_type) if live_url else ""
        except Exception:
            fetched = ""

        if not fetched or fetched.startswith("[Could not fetch"):
            label = "Unknown"
            with get_db(write=True) as conn2:
                conn2.execute("UPDATE content_data SET ai_human = ? WHERE id = ?", (label, content_id))
            results["unknown"] += 1
            continue

        try:
            resp = chat_completion_with_fallback(
                model=settings.OPENAI_MODEL,
                operation="content.backfill_ai_human_detection",
                max_tokens=100,
                temperature=0,
                messages=[
                    {"role": "system", "content": (
                        "You are a content authenticity analyzer. Given a piece of web content, "
                        "determine what percentage is AI-generated vs human-written. "
                        "Consider: repetitive patterns, unnatural phrasing, over-optimized keywords, "
                        "lack of personal voice, generic transitions as AI signals. "
                        "Return ONLY valid JSON: "
                        '{"ai_percentage": <0-100>, "human_percentage": <0-100>, '
                        '"label": "AI" | "Human" | "Hybrid", "reason": "<one-line summary>"}'
                    )},
                    {"role": "user", "content": (
                        f"Analyze this content and estimate AI vs human writing percentages:\n\n"
                        f"URL: {live_url}\n"
                        f"Type: {content_type or 'Unknown'}\n\n"
                        f"── Content ──\n{fetched[:6000]}\n──\n\n"
                        f"What percentage is AI-generated vs human-written?"
                    )}
                ],
                response_format={"type": "json_object"},
                timeout=15,
            )
            detect_raw = resp.choices[0].message.content
            detect_result = json.loads(_extract_json_object(detect_raw))
            ai_pct = int(detect_result.get("ai_percentage", 0))
            human_pct = int(detect_result.get("human_percentage", 100 - ai_pct))
            label = f"{ai_pct}% AI, {human_pct}% Human"
            with get_db(write=True) as conn2:
                conn2.execute("UPDATE content_data SET ai_human = ? WHERE id = ?", (label, content_id))
            results["detected"] += 1
        except Exception as e:
            with get_db(write=True) as conn2:
                conn2.execute("UPDATE content_data SET ai_human = 'Unknown' WHERE id = ?", (content_id,))
            results["failed"] += 1

    return results


# ── AI content review ────────────────────────────────────────
# Storage:  content_reviews table (one row per content_data row, UPSERT on re-run)
# Runner:   services/ai_review.run_ai_review (background task)

def _serialize_review(content_row: dict, review_row: dict | None) -> dict:
    """Combine a content_data row + its content_reviews row into the API shape."""
    out = dict(content_row)
    # Surface the team label so the frontend doesn't need to duplicate TYPE_TO_DEPT
    out["team"] = type_to_team_label(out.get("type"))
    if review_row:
        r = dict(review_row)
        if r.get("review_json"):
            try:
                r["review_json"] = json.loads(r["review_json"])
            except json.JSONDecodeError:
                pass
        out["review"] = r
    else:
        out["review"] = None
    return out


@router.post("/{content_id}/review")
def trigger_review(
    content_id: int,
    bg: BackgroundTasks,
    user: dict = Depends(require_section("content", need_edit=True)),
):
    """Queue an AI review for one content_data row. Returns immediately;
    poll GET /api/content/{id}/review for status (pending → running → completed/failed)."""
    with get_db() as conn:
        exists = conn.execute(
            "SELECT id FROM content_data WHERE id = ?", (content_id,)
        ).fetchone()
    if not exists:
        raise HTTPException(status_code=404, detail=f"content_data row {content_id} not found")
    _mark_pending(content_id)
    queue_review(content_id)
    return {"message": "AI review queued", "content_id": content_id, "status": "pending"}


@router.get("/{content_id}/review")
def get_review(
    content_id: int,
    user: dict = Depends(require_section("content")),
):
    """Get the latest review for a single content_data row (may be in any status, or absent)."""
    with get_db() as conn:
        content_row = conn.execute(
            "SELECT * FROM content_data WHERE id = ?", (content_id,)
        ).fetchone()
        if not content_row:
            raise HTTPException(status_code=404, detail=f"content_data row {content_id} not found")
        review_row = conn.execute(
            "SELECT * FROM content_reviews WHERE content_id = ?", (content_id,)
        ).fetchone()
    return _serialize_review(dict(content_row), dict(review_row) if review_row else None)


# ── Employee report (per-day breakdown + AI review insights) ─────
# Aggregates content_data + content_reviews into a single JSON response.
# Drives the Reports tab in the UI.

# Map content_data.type → list of [review_json key, display label] for that type's rubric.
# Mirrors services/ai_review.TYPE_TO_DEPT — when a type maps to dept X, this map
# uses dept X's score keys (defined by the prompts in services/prompt.py).
#
#   content        prompt → writing_quality / seo / brand_alignment / engagement
#   product-listing prompt → accuracy / description / media / categorization
#   marketing      prompt → creative / audience / channel / brand
#   seo            prompt → keyword / onpage / technical / content_intent
_CONTENT_RUBRIC   = [("writing_quality_score", "Writing"), ("seo_score", "SEO"),
                     ("brand_alignment_score", "Brand"),    ("engagement_score", "Engagement")]
_LISTING_RUBRIC   = [("accuracy_score", "Accuracy"),       ("description_score", "Description"),
                     ("media_score", "Media"),             ("categorization_score", "Categorization")]
_MARKETING_RUBRIC = [("creative_score", "Creative"),       ("audience_score", "Audience Fit"),
                     ("channel_score", "Channel"),         ("brand_score", "Brand")]
_SEO_RUBRIC       = [("keyword_score", "Keyword Strategy"),("onpage_score", "On-Page"),
                     ("technical_score", "Technical"),     ("content_intent_score", "Search Intent")]

RUBRIC_BY_TYPE: dict[str, list[tuple[str, str]]] = {
    "Blogs":            _CONTENT_RUBRIC,
    "Guest Blog":       _CONTENT_RUBRIC,
    "FAQs":             _CONTENT_RUBRIC,
    "Product":          _LISTING_RUBRIC,
    "Meta Description": _SEO_RUBRIC,
    "Collection":       _SEO_RUBRIC,
    "Pinterst poster description":  _MARKETING_RUBRIC,
    "Pinterest poster description": _MARKETING_RUBRIC,
}


@router.get("/employee-report")
def employee_report(
    employee: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    user: dict = Depends(require_section("content")),
):
    """Per-employee performance report aggregated from content_data + content_reviews.

    Shape (top-level keys):
      employee, date_range, totals, by_type, daily[], reviews, low_scoring_items[]

    The `daily` list is the per-day breakdown — one entry per date the employee
    has rows on, with counts split by status and a nested `review_summary`.
    """
    where = ["employee IS NOT NULL", "employee != ''"]
    params: list = []
    if employee:
        where.append("employee = ?"); params.append(employee)
    if date_from:
        where.append("date >= ?"); params.append(date_from)
    if date_to:
        where.append("date <= ?"); params.append(date_to)
    where_sql = " AND ".join(where)

    with get_db() as conn:
        # If no employee specified, default to the one with the most rows in range.
        if not employee:
            row = conn.execute(
                f"SELECT employee FROM content_data WHERE {where_sql} "
                f"GROUP BY employee ORDER BY COUNT(*) DESC LIMIT 1",
                params,
            ).fetchone()
            if not row:
                # No data at all
                return {
                    "employee": None,
                    "date_range": {"from": date_from, "to": date_to},
                    "totals": {"assigned": 0, "posted": 0, "changed": 0, "pending": 0, "completion_pct": 0.0},
                    "by_type": [], "daily": [],
                    "reviews": {"total": 0, "avg_score": 0, "pass_rate": 0.0,
                                "grade_distribution": {}, "recommendation_distribution": {},
                                "weak_areas_by_type": []},
                    "low_scoring_items": [],
                }
            employee = row["employee"]
            # Re-pin the WHERE clause now that we know the employee
            where = ["employee = ?"]
            params = [employee]
            if date_from: where.append("date >= ?"); params.append(date_from)
            if date_to:   where.append("date <= ?"); params.append(date_to)
            where_sql = " AND ".join(where)

        # All employees in scope — for the dropdown on the frontend
        emp_options = [
            r["employee"] for r in conn.execute(
                "SELECT employee FROM content_data WHERE employee IS NOT NULL AND employee != '' "
                "GROUP BY employee ORDER BY COUNT(*) DESC"
            ).fetchall()
        ]

        # 1) Per-day status counts (the spine of the per-day report)
        daily_rows = conn.execute(
            f"""
            SELECT
                date,
                COUNT(*)                                            AS assigned,
                SUM(CASE WHEN status='Posted'                    THEN 1 ELSE 0 END) AS posted,
                SUM(CASE WHEN status='Changed'                   THEN 1 ELSE 0 END) AS changed,
                SUM(CASE WHEN status IS NULL OR status=''        THEN 1 ELSE 0 END) AS pending
            FROM content_data
            WHERE {where_sql}
            GROUP BY date
            ORDER BY date DESC
            """,
            params,
        ).fetchall()

        # 2) Per-day type counts (nested under each daily row as a small dict)
        type_rows = conn.execute(
            f"SELECT date, type, COUNT(*) AS n FROM content_data WHERE {where_sql} "
            f"GROUP BY date, type",
            params,
        ).fetchall()
        types_by_date: dict[str, dict[str, int]] = {}
        for r in type_rows:
            types_by_date.setdefault(r["date"], {})[r["type"] or "—"] = r["n"]

        # 3) Per-day review aggregates (LEFT join — only completed reviews)
        review_rows = conn.execute(
            f"""
            SELECT
                cd.date,
                COUNT(cr.id)                                       AS n_reviews,
                AVG(cr.score)                                      AS avg_score,
                SUM(CASE WHEN cr.score >= 70 THEN 1 ELSE 0 END)    AS pass_count,
                SUM(CASE WHEN cr.score <  70 THEN 1 ELSE 0 END)    AS low_count
            FROM content_data cd
            JOIN content_reviews cr ON cr.content_id = cd.id AND cr.status = 'completed'
            WHERE {where_sql.replace('employee', 'cd.employee').replace('date', 'cd.date')}
            GROUP BY cd.date
            """,
            params,
        ).fetchall()
        review_by_date = {r["date"]: dict(r) for r in review_rows}

        # 4) Roll-up totals
        totals_row = conn.execute(
            f"""
            SELECT
                COUNT(*)                                                  AS assigned,
                SUM(CASE WHEN status='Posted'             THEN 1 ELSE 0 END) AS posted,
                SUM(CASE WHEN status='Changed'            THEN 1 ELSE 0 END) AS changed,
                SUM(CASE WHEN status IS NULL OR status='' THEN 1 ELSE 0 END) AS pending
            FROM content_data
            WHERE {where_sql}
            """,
            params,
        ).fetchone()
        totals = dict(totals_row)
        assigned = totals["assigned"] or 0
        completed = (totals["posted"] or 0) + (totals["changed"] or 0)
        totals["completion_pct"] = round((completed / assigned) * 100, 1) if assigned else 0.0

        # 5) Aggregate by type (totals across the date range)
        type_totals_rows = conn.execute(
            f"""
            SELECT
                type,
                COUNT(*)                                                  AS total,
                SUM(CASE WHEN status='Posted'             THEN 1 ELSE 0 END) AS posted,
                SUM(CASE WHEN status='Changed'            THEN 1 ELSE 0 END) AS changed,
                SUM(CASE WHEN status IS NULL OR status='' THEN 1 ELSE 0 END) AS pending
            FROM content_data
            WHERE {where_sql}
            GROUP BY type
            ORDER BY total DESC
            """,
            params,
        ).fetchall()

        # by_process — what kind of work the employee actually performed
        # (Wriiten, Internal Linking, Tagging, …). Rows with blank/NULL process
        # are bucketed as "—" so the breakdown is exhaustive.
        process_totals_rows = conn.execute(
            f"""
            SELECT
                COALESCE(NULLIF(process, ''), '—')                       AS process,
                COUNT(*)                                                  AS total,
                SUM(CASE WHEN status='Posted'             THEN 1 ELSE 0 END) AS posted,
                SUM(CASE WHEN status='Changed'            THEN 1 ELSE 0 END) AS changed,
                SUM(CASE WHEN status IS NULL OR status='' THEN 1 ELSE 0 END) AS pending
            FROM content_data
            WHERE {where_sql}
            GROUP BY COALESCE(NULLIF(process, ''), '—')
            ORDER BY total DESC
            """,
            params,
        ).fetchall()

        # 6) Review distributions + weak areas — needs the actual review_json blobs
        rev_rows = conn.execute(
            f"""
            SELECT cd.type, cr.score, cr.grade, cr.recommendation, cr.review_json
            FROM content_reviews cr
            JOIN content_data cd ON cd.id = cr.content_id
            WHERE cr.status = 'completed'
              AND {where_sql.replace('employee', 'cd.employee').replace('date', 'cd.date')}
            """,
            params,
        ).fetchall()

        grade_dist: dict[str, int] = {}
        rec_dist:   dict[str, int] = {}
        score_total = 0
        score_count = 0
        pass_count = 0
        # category_sums[type][category_key] = (sum, count)
        cat_sums: dict[str, dict[str, tuple[float, int]]] = {}

        for r in rev_rows:
            score = r["score"]
            if score is not None:
                score_total += score
                score_count += 1
                if score >= 70:
                    pass_count += 1
            grade = r["grade"] or "?"
            grade_dist[grade] = grade_dist.get(grade, 0) + 1
            rec = r["recommendation"] or "?"
            rec_dist[rec] = rec_dist.get(rec, 0) + 1

            # Parse review_json and accumulate category scores per type
            try:
                blob = json.loads(r["review_json"] or "{}")
            except json.JSONDecodeError:
                continue
            t = r["type"]
            if not t or t not in RUBRIC_BY_TYPE:
                continue
            for key, _label in RUBRIC_BY_TYPE[t]:
                v = blob.get(key)
                if v is None:
                    continue
                try:
                    fv = float(v)
                except (TypeError, ValueError):
                    continue
                bucket = cat_sums.setdefault(t, {})
                prev_sum, prev_cnt = bucket.get(key, (0.0, 0))
                bucket[key] = (prev_sum + fv, prev_cnt + 1)

        # Shape weak_areas — per type, list of categories with averages, mark lowest
        weak_areas_by_type: list[dict] = []
        for t, bucket in cat_sums.items():
            cats: list[dict] = []
            for key, label in RUBRIC_BY_TYPE[t]:
                if key in bucket:
                    s, n = bucket[key]
                    cats.append({"key": key, "label": label, "avg": round(s / n, 1), "n": n})
            if not cats:
                continue
            min_avg = min(c["avg"] for c in cats)
            for c in cats:
                c["weakest"] = (c["avg"] == min_avg)
            weak_areas_by_type.append({
                "type": t,
                "n_reviews": max(c["n"] for c in cats),
                "categories": cats,
            })
        weak_areas_by_type.sort(key=lambda x: -x["n_reviews"])

        # 7) Low-scoring items (the actionable list)
        low_rows = conn.execute(
            f"""
            SELECT cd.id, cd.date, cd.type, cd.process, cd.live_url, cd.status AS content_status,
                   cr.score, cr.grade, cr.recommendation, cr.review_json, cr.completed_at
            FROM content_reviews cr
            JOIN content_data cd ON cd.id = cr.content_id
            WHERE cr.status = 'completed' AND cr.score < 70
              AND {where_sql.replace('employee', 'cd.employee').replace('date', 'cd.date')}
            ORDER BY cr.score ASC
            LIMIT 25
            """,
            params,
        ).fetchall()
        low_scoring_items: list[dict] = []
        for r in low_rows:
            d = dict(r)
            summary = None
            try:
                blob = json.loads(d["review_json"] or "{}")
                summary = blob.get("summary")
            except json.JSONDecodeError:
                pass
            d["summary"] = summary
            d.pop("review_json", None)  # don't dump the whole blob in the list
            low_scoring_items.append(d)

    # ── Assemble the per-day list ────────────────────────────────────
    daily: list[dict] = []
    for r in daily_rows:
        date_str = r["date"]
        rev = review_by_date.get(date_str, {})
        n_rev = rev.get("n_reviews") or 0
        avg = rev.get("avg_score")
        daily.append({
            "date":     date_str,
            "assigned": r["assigned"] or 0,
            "posted":   r["posted"]   or 0,
            "changed":  r["changed"]  or 0,
            "pending":  r["pending"]  or 0,
            "by_type":  types_by_date.get(date_str, {}),
            "reviews": {
                "completed": n_rev,
                "avg_score": round(avg, 1) if avg is not None else None,
                "pass_count": rev.get("pass_count") or 0,
                "low_count":  rev.get("low_count")  or 0,
            },
        })

    return {
        "employee": employee,
        "employee_options": emp_options,
        "date_range": {
            "from": date_from or (daily[-1]["date"] if daily else None),
            "to":   date_to   or (daily[0]["date"]  if daily else None),
        },
        "totals": totals,
        "by_type":    [dict(r) for r in type_totals_rows],
        "by_process": [dict(r) for r in process_totals_rows],
        "daily": daily,
        "reviews": {
            "total":     score_count,
            "avg_score": round(score_total / score_count, 1) if score_count else 0,
            "pass_rate": round((pass_count / score_count) * 100, 1) if score_count else 0.0,
            "grade_distribution":          grade_dist,
            "recommendation_distribution": rec_dist,
            "weak_areas_by_type":          weak_areas_by_type,
        },
        "low_scoring_items": low_scoring_items,
    }


@router.get("/reviews")
def list_reviews(
    status: str | None = None,
    type: str | None = None,
    team: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    limit: int = 100,
    user: dict = Depends(require_section("content")),
):
    """List recent reviews joined with their content_data rows.

    Filters (all optional):
      status     — pending | running | completed | failed
      type       — content_data.type (Blogs / Product / Meta Description / …)
      team       — department slug: content | product-listing | marketing | seo
      date_from  — earliest content_data.date (YYYY-MM-DD)
      date_to    — latest content_data.date (YYYY-MM-DD)
    Ordered by completed_at DESC (then started_at DESC for in-flight rows).
    """
    from services.ai_review import TYPE_TO_DEPT  # local import — avoid top-of-file churn

    where = ["1=1"]
    params: list = []
    if status:    where.append("cr.status = ?");    params.append(status)
    if type:      where.append("cd.type = ?");      params.append(type)
    if date_from: where.append("cd.date >= ?");     params.append(date_from)
    if date_to:   where.append("cd.date <= ?");     params.append(date_to)

    # Team filter — convert team slug to the list of content types that map to it,
    # then apply as an IN clause so the SQL LIMIT works correctly.
    if team:
        team_types = [t for t, dept in TYPE_TO_DEPT.items() if dept == team]
        if not team_types:
            return {"items": [], "count": 0, "team_counts": {},
                    "teams": [{"slug": s, "label": l} for s, l in TEAM_LABEL.items()]}
        placeholders = ",".join("?" * len(team_types))
        where.append(f"cd.type IN ({placeholders})")
        params.extend(team_types)

    clause = " AND ".join(where)

    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT
                cd.id            AS content_id,
                cd.date, cd.live_url, cd.employee, cd.status AS content_status, cd.type, cd.process,
                cr.id            AS review_id,
                cr.status        AS review_status,
                cr.score, cr.grade, cr.recommendation, cr.review_json, cr.error,
                cr.started_at, cr.completed_at
            FROM content_reviews cr
            JOIN content_data cd ON cd.id = cr.content_id
            WHERE {clause}
            ORDER BY COALESCE(cr.completed_at, cr.started_at) DESC
            LIMIT ?
            """,
            params + [max(1, min(limit, 500))],
        ).fetchall()

        # Per-team totals — independent of LIMIT and of the team filter so chip
        # counts stay accurate even when items[] is truncated or filtered.
        count_where = ["1=1"]
        count_params: list = []
        if status:    count_where.append("cr.status = ?");    count_params.append(status)
        if type:      count_where.append("cd.type = ?");      count_params.append(type)
        if date_from: count_where.append("cd.date >= ?");     count_params.append(date_from)
        if date_to:   count_where.append("cd.date <= ?");     count_params.append(date_to)
        count_clause = " AND ".join(count_where)
        count_rows = conn.execute(
            f"""
            SELECT cd.type, COUNT(*) AS n
            FROM content_reviews cr
            JOIN content_data cd ON cd.id = cr.content_id
            WHERE {count_clause}
            GROUP BY cd.type
            """,
            count_params,
        ).fetchall()

    items = []
    for r in rows:
        d = dict(r)
        if d.get("review_json"):
            try:
                d["review_json"] = json.loads(d["review_json"])
            except json.JSONDecodeError:
                pass
        # Derive team from the row's type so the frontend stays dumb about mapping.
        d["team_slug"]  = type_to_dept(d.get("type"))
        d["team_label"] = type_to_team_label(d.get("type"))
        items.append(d)

    # Aggregate the per-type counts into per-team counts.
    team_counts: dict[str, int] = {}
    for r in count_rows:
        slug = type_to_dept(r["type"])
        team_counts[slug] = team_counts.get(slug, 0) + r["n"]

    return {
        "items": items,
        "count": len(items),
        "team_counts": team_counts,
        "teams": [{"slug": s, "label": l} for s, l in TEAM_LABEL.items()],
    }


# ── Reports (department × date) ──────────────────────────────
# Powers the Reports tab UI. Joins content_data with content_reviews
# and shapes each row into a ReportTask the frontend already understands.

def _slug_to_title(url: str) -> str:
    if not url:
        return "Untitled"
    slug = url.rstrip("/").rsplit("/", 1)[-1].split("?")[0].split("#")[0]
    title = slug.replace("-", " ").replace("_", " ").strip()
    return title.title() if title else "Untitled"


def _map_content_type(t: str) -> str:
    t = (t or "").strip().lower()
    if "blog" in t:       return "blog"
    if "meta" in t:       return "spec"
    if "product" in t:    return "spec"
    if "collection" in t: return "research"
def _status_to_pct(status: str) -> int:
    s = (status or "").strip().lower()
    if "posted" in s:  return 100
    if "changed" in s: return 75
    return 25  # blank ≈ pending


def _severity_from_score(score: int | None) -> str:
    s = score or 0
    if s < 60: return "high"
    if s < 80: return "medium"
    return "low"


def _classify_improvement(text: str) -> str:
    t = (text or "").lower()
    if any(w in t for w in ("seo", "keyword", "meta description", "search")):     return "SEO"
    if any(w in t for w in ("grammar", "spell", "punct", "apostrophe", "tense")): return "Grammar"
    if any(w in t for w in ("tone", "voice", "brand")):                            return "Tone"
    if any(w in t for w in ("read", "sentence", "paragraph", "subhead")):          return "Readability"
    if any(w in t for w in ("struct", "outline", "hierarchy", "heading")):         return "Structure"
    if any(w in t for w in ("image", "media", "alt ", "photo")):                   return "Media"
    if any(w in t for w in ("fact", "citation", "accuracy", "source")):            return "Factual"
    if any(w in t for w in ("cta", "call-to-action", "call to action")):           return "CTA"
    return "Quality"


_ACRONYMS = {"seo", "cta", "ux", "ui", "api", "url", "faq"}
_RENAMES = {"Onpage": "On-Page", "Ctr": "CTR"}

def _humanize(key: str) -> str:
    parts = []
    for w in key.replace("_", " ").split():
        parts.append(w.upper() if w.lower() in _ACRONYMS else w.capitalize())
    out = " ".join(parts)
    return _RENAMES.get(out, out)


def _build_report_task(row) -> dict:
    live_url = (row["live_url"] or "").strip()
    ai_issues: list[dict] = []
    audits: list[dict] = []
    review_data: dict | None = None

    rev_raw = row["review_json"] if "review_json" in row.keys() else None
    if rev_raw:
        try:
            rev = json.loads(rev_raw)
        except Exception:
            rev = {}

        overall = rev.get("overall_score") or row["review_score"] or 0
        sev = _severity_from_score(overall)

        # AI Review Issues — the improvements array from the AI grader.
        for imp in (rev.get("improvements") or []):
            ai_issues.append({
                "category": _classify_improvement(imp),
                "severity": sev,
                "message": imp,
                "location": None,
            })

        # Audit Improvements — one entry per sub-score (writing_quality_score,
        # seo_score, etc). Sub-scores are 0–25 in the data; normalise to /100.
        for k, v in rev.items():
            if not (isinstance(k, str) and k.endswith("_score") and k != "overall_score"):
                continue
            try:
                sub = int(v or 0)
            except (TypeError, ValueError):
                continue
            area = _humanize(k[:-len("_score")])
            audits.append({
                "area": area,
                "score": min(100, max(0, sub * 4)),
                "improvement": f"Currently scoring {sub}/25 in {area}. Focus on this dimension to lift overall content quality.",
            })

        raw_subscores: dict[str, int] = {}
        for k, v in rev.items():
            if isinstance(k, str) and k.endswith("_score") and k != "overall_score":
                try:
                    raw_subscores[k] = int(v or 0)
                except (TypeError, ValueError):
                    pass

        review_data = {
            "score": int(overall),
            "grade": row["review_grade"] or rev.get("grade"),
            "recommendation": row["review_recommendation"] or rev.get("recommendation"),
            "strengths": rev.get("strengths") or [],
            "summary": rev.get("summary") or "",
            "subscores": raw_subscores,
        }

    return {
        "id": f"task_{row['id']}",
        "title": _slug_to_title(live_url),
        "type": _map_content_type(row["type"] or ""),
        "status": (row["status"] or "").strip(),  # raw workflow: "Posted" | "Changed" | ""
        "completion_pct": _status_to_pct(row["status"] or ""),
        "assigned_on": row["date"],
        "due_on": row["date"],
        "link": live_url or None,
        "ai_issues": ai_issues or None,
        "audits": audits or None,
        "review": review_data,
    }


def _grade_from_score(score: float) -> str:
    if score >= 90: return "A"
    if score >= 80: return "B"
    if score >= 70: return "C"
    if score >= 60: return "D"
    return "F"


def _top_messages(tasks: list[dict], key: str, value_key: str, limit: int = 3) -> list[str]:
    """Top N unique messages across an employee's tasks, ranked by frequency
    then by first-seen order. Used for the compact "top AI findings" and
    "top audit improvements" lists in the summary card."""
    freq: dict[str, int] = {}
    order: list[str] = []
    for t in tasks:
        for item in (t.get(key) or []):
            msg = (item.get(value_key) or "").strip()
            if not msg:
                continue
            if msg not in freq:
                freq[msg] = 0
                order.append(msg)
            freq[msg] += 1
    return sorted(order, key=lambda m: (-freq[m], order.index(m)))[:limit]


def _employee_totals(tasks: list[dict]) -> dict:
    """Aggregate per-employee stats used by the Reports summary card."""
    reviewed = sum(1 for t in tasks if t.get("review"))
    scores = [t["review"]["score"] for t in tasks if t.get("review") and t["review"].get("score")]
    avg_score = round(sum(scores) / len(scores), 1) if scores else 0
    posted = sum(1 for t in tasks if "posted" in (t.get("status") or "").lower())
    changed = sum(1 for t in tasks if "changed" in (t.get("status") or "").lower())
    pending = sum(1 for t in tasks if "posted" not in (t.get("status") or "").lower() and "changed" not in (t.get("status") or "").lower())

    rec_counts: dict[str, int] = {}
    for t in tasks:
        rec = (t.get("review") or {}).get("recommendation")
        if rec:
            rec_counts[rec] = rec_counts.get(rec, 0) + 1
    top_rec = max(rec_counts, key=lambda k: rec_counts[k]) if rec_counts else None

    # Sub-score averages — each sub-score is 0-25 in review_json, we normalise
    # to /100 so it lines up with the donut and is easy to read.
    sub_sums: dict[str, list[int]] = {}
    for t in tasks:
        for k, v in ((t.get("review") or {}).get("subscores") or {}).items():
            sub_sums.setdefault(k, []).append(int(v))
    subscores_avg: dict[str, float] = {}
    for k, vs in sub_sums.items():
        if not vs:
            continue
        avg_25 = sum(vs) / len(vs)
        subscores_avg[_humanize(k[:-len("_score")])] = round(avg_25 * 4, 1)

    return {
        "reviewed_count": reviewed,
        "avg_score": avg_score,
        "avg_grade": _grade_from_score(avg_score) if scores else None,
        "posted": posted,
        "changed": changed,
        "pending": pending,
        "recommendations": rec_counts,
        "top_recommendation": top_rec,
        "subscores_avg": subscores_avg,
        "top_issues": _top_messages(tasks, "ai_issues", "message"),
        "top_audits": _top_messages(tasks, "audits", "improvement"),
    }


@router.get("/reports")
def get_department_report(
    department: str = "content",
    date: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    user: dict = Depends(require_section("content")),
):
    """Day-level employee report for a department.

    Only the `content` department is wired to real data (content_data +
    content_reviews). Other departments return an empty list — the UI
    renders an empty state for those.
    """
    from services.ai_review import TYPE_TO_DEPT

    dept_slug = {"product": "product-listing"}.get(department, department)
    if department == "all":
        dept_types = list(TYPE_TO_DEPT.keys())
    else:
        dept_types = [t for t, d in TYPE_TO_DEPT.items() if d == dept_slug]

    empty_summary = {"total": 0, "posted": 0, "changed": 0, "pending": 0, "reviewed": 0, "days": []}
    if not dept_types:
        return {
            "department": department,
            "date": date,
            "date_from": date_from,
            "date_to": date_to,
            "available_dates": [],
            "summary": empty_summary,
            "employees": [],
        }

    placeholders = ",".join("?" * len(dept_types))

    with get_db() as conn:
        date_rows = conn.execute(f"""
            SELECT cd.date AS reviewed_date
            FROM content_data cd
            WHERE cd.date IS NOT NULL AND cd.date != ''
              AND cd.type IN ({placeholders})
            GROUP BY cd.date
            ORDER BY cd.date DESC
        """, dept_types).fetchall()
        available_dates = [r["reviewed_date"] for r in date_rows]

        d_from = date_from or date or (available_dates[0] if available_dates else None)
        d_to = date_to or date or d_from

        if not d_from:
            return {
                "department": department,
                "date": None,
                "date_from": None,
                "date_to": None,
                "available_dates": available_dates,
                "summary": empty_summary,
                "employees": [],
            }

        summary_rows = conn.execute(f"""
            SELECT
                cd.date,
                cd.type AS category,
                COUNT(cd.id) AS total,
                SUM(CASE WHEN LOWER(TRIM(COALESCE(cd.status, ''))) LIKE '%posted%' THEN 1 ELSE 0 END) AS posted,
                SUM(CASE WHEN LOWER(TRIM(COALESCE(cd.status, ''))) LIKE '%changed%' THEN 1 ELSE 0 END) AS changed,
                SUM(CASE WHEN LOWER(TRIM(COALESCE(cd.status, ''))) NOT LIKE '%posted%' AND LOWER(TRIM(COALESCE(cd.status, ''))) NOT LIKE '%changed%' THEN 1 ELSE 0 END) AS pending,
                COUNT(DISTINCT cr.content_id) AS reviewed
            FROM content_data cd
            LEFT JOIN content_reviews cr
              ON cr.content_id = cd.id AND cr.status = 'completed'
            WHERE cd.date BETWEEN ? AND ?
              AND cd.type IN ({placeholders})
            GROUP BY cd.date, cd.type
            ORDER BY cd.date DESC, total DESC
        """, [d_from, d_to] + dept_types).fetchall()

        day_map: dict[str, dict] = {}
        summary = {"total": 0, "posted": 0, "changed": 0, "pending": 0, "reviewed": 0, "days": []}
        for r in summary_rows:
            day = day_map.setdefault(r["date"], {
                "date": r["date"],
                "total": 0,
                "posted": 0,
                "changed": 0,
                "pending": 0,
                "reviewed": 0,
                "categories": [],
            })
            cat = {
                "category": r["category"] or "Uncategorized",
                "total": r["total"] or 0,
                "posted": r["posted"] or 0,
                "changed": r["changed"] or 0,
                "pending": r["pending"] or 0,
                "reviewed": r["reviewed"] or 0,
            }
            day["categories"].append(cat)
            for key in ("total", "posted", "changed", "pending", "reviewed"):
                day[key] += cat[key]
                summary[key] += cat[key]
        summary["days"] = list(day_map.values())

        rows = conn.execute(f"""
            SELECT cd.id, cd.date, cd.live_url, cd.employee, cd.status, cd.type,
                   cr.score         AS review_score,
                   cr.grade         AS review_grade,
                   cr.recommendation AS review_recommendation,
                   cr.review_json   AS review_json
            FROM content_data cd
            LEFT JOIN content_reviews cr
              ON cr.content_id = cd.id AND cr.status = 'completed'
            WHERE cd.date BETWEEN ? AND ?
              AND cd.type IN ({placeholders})
            ORDER BY cd.employee, cd.id
        """, [d_from, d_to] + dept_types).fetchall()

    role_label = {
        "content": "Content Specialist",
        "seo": "SEO Specialist",
        "product-listing": "Product Listing Specialist",
        "marketing": "Marketing Specialist",
    }.get(dept_slug, "Specialist")

    grouped: dict[str, list] = {}
    for r in rows:
        emp = (r["employee"] or "Unassigned").strip()
        grouped.setdefault(emp, []).append(r)

    employees = []
    for idx, (emp_name, task_rows) in enumerate(grouped.items()):
        tasks = [_build_report_task(r) for r in task_rows]
        totals = _employee_totals(tasks)
        slim_tasks = []
        for t in tasks:
            slim = {
                "id": t["id"],
                "title": t["title"],
                "type": t["type"],
                "status": t.get("status"),
                "completion_pct": t["completion_pct"],
                "assigned_on": t.get("assigned_on"),
                "due_on": t.get("due_on"),
                "link": t.get("link"),
            }
            rv = t.get("review")
            slim["review"] = {
                "score": rv.get("score"),
                "grade": rv.get("grade"),
                "recommendation": rv.get("recommendation"),
            } if rv else None
            slim_tasks.append(slim)

        employees.append({
            "id": f"emp_{idx}",
            "name": emp_name,
            "role": role_label,
            "totals": totals,
            "tasks": slim_tasks,
        })

    return {
        "department": department,
        "date": d_from,
        "date_from": d_from,
        "date_to": d_to,
        "available_dates": available_dates,
        "summary": summary,
        "employees": employees,
    }

    with get_db() as conn:
        # Group by the content's own date (content_data.date) — i.e. when the
        # work was actually posted/done — not when the AI happened to grade it.
        # cr.content_id → cd.id is the join key; cd.date is already YYYY-MM-DD.
        date_rows = conn.execute("""
            SELECT cd.date AS reviewed_date
            FROM content_reviews cr
            JOIN content_data cd ON cd.id = cr.content_id
            WHERE cr.status = 'completed' AND cd.date IS NOT NULL AND cd.date != ''
            GROUP BY cd.date
            ORDER BY cd.date DESC
        """).fetchall()
        available_dates = [r["reviewed_date"] for r in date_rows]

        if not date:
            date = available_dates[0] if available_dates else None

        if department != "content" or not date:
            return {
                "department": department,
                "date": date,
                "available_dates": available_dates,
                "employees": [],
            }

        # INNER JOIN: every returned task has a completed review AND its
        # content_data.date matches the selected day.
        rows = conn.execute("""
            SELECT cd.id, cd.date, cd.live_url, cd.employee, cd.status, cd.type,
                   cr.score         AS review_score,
                   cr.grade         AS review_grade,
                   cr.recommendation AS review_recommendation,
                   cr.review_json   AS review_json
            FROM content_data cd
            JOIN content_reviews cr
              ON cr.content_id = cd.id AND cr.status = 'completed'
            WHERE cd.date = ?
            ORDER BY cd.employee, cd.id
        """, (date,)).fetchall()

    grouped: dict[str, list] = {}
    for r in rows:
        emp = (r["employee"] or "Unassigned").strip()
        grouped.setdefault(emp, []).append(r)

    employees = []
    for idx, (emp_name, task_rows) in enumerate(grouped.items()):
        tasks = [_build_report_task(r) for r in task_rows]
        totals = _employee_totals(tasks)
        # Strip heavy per-task fields after aggregation — they're already
        # rolled into `totals.top_issues`/`top_audits`/`subscores_avg` and
        # the frontend card doesn't render them per-task. Shaves the response
        # from ~630 KB to ~115 KB for 264 tasks (8.8s → ~1s over HTTP).
        slim_tasks = []
        for t in tasks:
            slim = {
                "id": t["id"],
                "title": t["title"],
                "type": t["type"],
                "status": t.get("status"),
                "completion_pct": t["completion_pct"],
                "assigned_on": t.get("assigned_on"),
                "due_on": t.get("due_on"),
                "link": t.get("link"),
            }
            rv = t.get("review")
            if rv:
                slim["review"] = {
                    "score": rv.get("score"),
                    "grade": rv.get("grade"),
                    "recommendation": rv.get("recommendation"),
                }
            else:
                slim["review"] = None
            slim_tasks.append(slim)

        employees.append({
            "id": f"emp_{idx}",
            "name": emp_name,
            "role": "Content Specialist",
            "totals": totals,
            "tasks": slim_tasks,
        })

    return {
        "department": department,
        "date": date,
        "available_dates": available_dates,
        "employees": employees,
    }


@router.get("/url-pageviews")
async def get_url_pageviews(
    url: str = Query(..., min_length=1, description="Full URL or path"),
    end_date: str | None = None,
    days: int = Query(14, ge=1, le=365),
    user: dict = Depends(require_dashboard_feature("content", "can_feature_content_pageviews")),
):
    """GA4 pageviews for a single content URL, charting a window that ends
    on `end_date` (defaults to today). Used by the per-task Pageviews chart
    in the Reports tab."""
    from datetime import datetime as _dt
    if not end_date:
        end_date = _dt.utcnow().date().isoformat()

    try:
        from services.ga4_service import fetch_pageviews_for_url
        data = fetch_pageviews_for_url(url, end_date, days)
        return {
            "url": url, "end_date": end_date, "days": days,
            "data": data, "source": "ga4",
        }
    except FileNotFoundError as e:
        return {
            "url": url, "end_date": end_date, "days": days,
            "data": [], "source": "none", "error": str(e),
        }
    except Exception as e:
        import traceback; traceback.print_exc()
        return {
            "url": url, "end_date": end_date, "days": days,
            "data": [], "source": "error", "error": str(e),
        }


@router.get("/blog-revenue-orders")
async def get_blog_revenue_orders(
    url: str = Query(..., min_length=1, description="Full blog URL or path"),
    date_from: str | None = None,
    date_to: str | None = None,
    days: int = Query(30, ge=1, le=365),
    user: dict = Depends(require_dashboard_feature("content", "can_feature_content_revenue_orders")),
):
    """Shopify orders/customers directly attributed to a blog landing page."""
    path = _content_url_path(url)
    if not path.startswith("/blogs/"):
        return {"url": url, "path": path, "orders": [], "total_revenue": 0.0, "total_orders": 0}

    try:
        from services.shopify_service import fetch_blog_order_details

        orders = fetch_blog_order_details(
            path,
            days=days,
            start_date=date_from,
            end_date=date_to,
        )
    except Exception as e:
        import traceback; traceback.print_exc()
        return {"url": url, "path": path, "orders": [], "total_revenue": 0.0, "total_orders": 0, "error": str(e)}

    return {
        "url": url,
        "path": path,
        "orders": orders,
        "total_revenue": round(sum(float(o.get("revenue") or 0) for o in orders), 2),
        "total_orders": len(orders),
    }


# ── Blog topics (AI-generated, Google Trends + OpenAI) ────────

_BLOG_TOPIC_STATUSES = {"pending", "accepted", "written", "rejected"}


@router.get("/blog-topics")
def list_blog_topics(
    limit: int = Query(30, ge=1, le=200),
    status: str | None = None,
    user: dict = Depends(require_section("content")),
):
    """List the most recently generated blog topics. Optional status filter."""
    cache_key = _content_cache_key("content:blog_topics:v1", {
        "limit": limit,
        "status": status or "",
    })
    cached = _content_cache_get(cache_key)
    if cached is not None:
        return cached

    sql = "SELECT * FROM blog_topics"
    params: list = []
    if status:
        sql += " WHERE status = ?"
        params.append(status)
    sql += " ORDER BY created_at DESC, id DESC LIMIT ?"
    params.append(limit)
    with get_db() as conn:
        rows = conn.execute(sql, params).fetchall()
    result = [dict(r) for r in rows]
    _content_cache_set(cache_key, result, ttl=_BLOG_TOPICS_CACHE_TTL)
    return result


@router.post("/blog-topics/generate")
async def generate_blog_topics_endpoint(
    body: dict = Body(None),
    count: int = Query(5, ge=1, le=10),
    user: dict = Depends(require_section("content", need_edit=True)),
):
    """Pull Google Trends data via SerpAPI, ask OpenAI to generate
    trend-driven blog topic ideas, and persist them to blog_topics.

    Optionally accepts a JSON body with:
      - custom_keywords: list[str] — custom seed words to check Google Trends for
      - count: int — number of topics to generate (max 5 default, max 10 with custom_keywords)

    When custom_keywords are provided, they replace the default fashion keywords
    and generate up to 10 topics from what's trending among those words."""
    try:
        from services.blog_topics import generate_blog_topics
        data = body or {}
        custom_keywords = data.get("custom_keywords")
        trend_queries = data.get("trend_queries")
        topic_count = data.get("count", count)
        result = generate_blog_topics(
            count=topic_count,
            custom_keywords=custom_keywords,
            trend_queries=trend_queries,
        )
        _content_cache_delete("content:blog_topics:v1:*")
        return result
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        import traceback; traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Blog topic generation failed: {e}")


@router.post("/blog-topics/{topic_id}/status")
def update_blog_topic_status(
    topic_id: int,
    data: dict,
    user: dict = Depends(require_section("content", need_edit=True)),
):
    """Update a blog topic's workflow status. Body: {"status": "..."} where
    status is one of: pending | accepted | written | rejected."""
    new_status = (data.get("status") or "").strip().lower()
    if new_status not in _BLOG_TOPIC_STATUSES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid status. Must be one of: {sorted(_BLOG_TOPIC_STATUSES)}",
        )
    with get_db(write=True) as conn:
        cur = conn.execute(
            "UPDATE blog_topics SET status = ? WHERE id = ?",
            (new_status, topic_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail=f"Blog topic {topic_id} not found")
    _content_cache_delete("content:blog_topics:v1:*")
    return {"id": topic_id, "status": new_status}


# ── Trending blog scraper (external fashion sites) ────────────────────────────

@router.get("/blog-topics/trending-scrape")
async def get_trending_blog_posts(
    days: int = Query(4, ge=1, le=30, description="How many days back to look"),
    refresh: bool = Query(False, description="Force a refresh by bypassing the cache"),
    ai: bool = Query(False, description="Rewrite scraped titles with AI to avoid plagiarism"),
    user: dict = Depends(require_section("content")),
):
    """
    Scrape recent blog posts from fashion sites (Vogue, WWW, Fashionista, PromGirl).
    If ai=true, scraped titles are rewritten by OpenAI into fresh unique topic ideas
    to avoid plagiarism/copyright — keeping fashion/dress theme intact.
    Results are cached for 24 hours to avoid hammering external sites.
    """
    cache_key = f"content:trending_scrape:v7:{days}d:ai={ai}"
    if not refresh:
        cached = _content_cache_get(cache_key)
        if cached is not None and cached.get("posts"):
            return cached

    try:
        import asyncio as _asyncio
        from services.blog_scraper import enhance_posts_with_ai, scrape_trending_blog_posts
        # Run in thread pool — scraping external sites is blocking I/O
        result = await _asyncio.to_thread(scrape_trending_blog_posts, days=days)
        if ai and result.get("posts"):
            result["posts"] = await _asyncio.to_thread(enhance_posts_with_ai, result["posts"])
        _content_cache_set(cache_key, result, ttl=86400)  # 24 hours
        return result
    except Exception as exc:
        import traceback as _tb
        _tb.print_exc()
        raise HTTPException(status_code=500, detail=f"Scraping failed: {exc}")
