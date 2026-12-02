"""Shared pure aggregation for saved GMC snapshots."""
import re


def has_gmc_errors(summary: dict) -> bool:
    return any(int(summary.get(key) or 0) > 0 for key in (
        "gmc_error_count", "gmc_shopping_disapproved_count", "gmc_local_disapproved_count",
    ))


def _product_id_from_gmc_id(product_id: str) -> str | None:
    match = re.search(r"shopify_[A-Z]{2}_([0-9]+)_([0-9]+)", str(product_id or ""))
    return match.group(1) if match else None


def _new_gmc_bucket() -> dict:
    return {
        "gmc_issue_count": 0,
        "gmc_error_count": 0,
        "gmc_warning_count": 0,
        "gmc_info_count": 0,
        "gmc_affected_variants": 0,
        "gmc_status_rows": 0,
        "gmc_shopping_approved_count": 0,
        "gmc_shopping_disapproved_count": 0,
        "gmc_shopping_pending_count": 0,
        "gmc_shopping_unknown_count": 0,
        "gmc_local_disapproved_count": 0,
        "codes": {},
        "descriptions": {},
    }


def _gmc_approval_status(bucket: dict) -> str:
    """Dashboard approval uses the same blocking issues as the GMC status column."""
    approved = bucket.get("gmc_shopping_approved_count", 0)
    pending = bucket.get("gmc_shopping_pending_count", 0)
    # Known errors from any displayed destination take priority over an
    # incomplete snapshot, including checkout and local-listing errors.
    if has_gmc_errors(bucket):
        return "partial" if approved else "disapproved"
    if pending and not approved:
        return "pending"
    if approved and not bucket.get("gmc_snapshot_partial"):
        return "approved"
    return "unknown"


def _gmc_bucket_from_statuses(statuses: list[dict]) -> dict[str, dict]:
    by_product: dict[str, dict] = {}
    for status in statuses:
        product_id = _product_id_from_gmc_id(status.get("productId", ""))
        if not product_id:
            continue

        bucket = by_product.setdefault(product_id, _new_gmc_bucket())
        bucket["gmc_status_rows"] += 1

        for destination in status.get("destinationStatuses", []) or []:
            dest_name = str(destination.get("destination") or "").lower()
            dest_status = str(destination.get("status") or "unknown").strip().lower()
            if dest_name == "shopping":
                if dest_status == "approved":
                    bucket["gmc_shopping_approved_count"] += 1
                elif dest_status == "disapproved":
                    bucket["gmc_shopping_disapproved_count"] += 1
                elif dest_status == "pending":
                    bucket["gmc_shopping_pending_count"] += 1
                else:
                    bucket["gmc_shopping_unknown_count"] += 1
            if "local" in dest_name and dest_status == "disapproved":
                bucket["gmc_local_disapproved_count"] += 1

        issues = status.get("itemLevelIssues", []) or []
        if issues:
            bucket["gmc_affected_variants"] += 1
            bucket["gmc_issue_count"] += len(issues)
            for issue in issues:
                severity = str(issue.get("severity") or "warning").lower()
                if severity == "error":
                    bucket["gmc_error_count"] += 1
                elif severity == "info":
                    bucket["gmc_info_count"] += 1
                else:
                    bucket["gmc_warning_count"] += 1
                code = str(issue.get("code") or "").strip()
                description = str(issue.get("description") or "").strip()
                if code:
                    bucket["codes"][code] = bucket["codes"].get(code, 0) + 1
                if description:
                    bucket["descriptions"][description] = bucket["descriptions"].get(description, 0) + 1

    for bucket in by_product.values():
        bucket["gmc_approval_status"] = _gmc_approval_status(bucket)
        bucket["gmc_top_codes"] = [
            {"code": code, "count": count}
            for code, count in sorted(bucket.pop("codes").items(), key=lambda item: item[1], reverse=True)[:5]
        ]
        bucket["gmc_top_issues"] = [
            {"description": description, "count": count}
            for description, count in sorted(bucket.pop("descriptions").items(), key=lambda item: item[1], reverse=True)[:5]
        ]
    return by_product
