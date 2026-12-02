"""Prompt construction and result handling for Viktor Listing Queue runs."""

from __future__ import annotations

import json
import ipaddress
import re
import uuid
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Mapping
from urllib.parse import urlsplit

from config import settings
from services.ai_monitor import track_ai_call
from services.viktor.listing_queue.client import (
    ViktorPublicAPIError,
    cancel_run,
    create_chat_completion,
    create_thread,
    continue_thread,
    download_artifact,
    get_result,
    get_run,
)


POLICY_VERSION = "1.3"
BATCH_WORKFLOW_VERSION = "1.0"
BATCH_STAGE_MODES = {
    "collect_sources": "read_only",
    "extract_line_sheet": "read_only",
    "inventory_discovery": "read_only",
    "shopify_preflight": "read_only",
    "resolve_missing_information": "read_only",
    "prepare_listing_plan": "read_only",
    "execute_listing": "execute",
    "verify_live": "read_only",
}
_BATCH_STOREFRONTS = {"tdo", "wdo", "im", "kos", "faire"}
_BATCH_STAGES_REQUIRING_STYLES = {
    "shopify_preflight",
    "resolve_missing_information",
    "prepare_listing_plan",
    "execute_listing",
    "verify_live",
}
POLICY_PATH = Path(__file__).with_name("system_prompt.md")
TERMINAL_PROVIDER_STATUSES = {
    "completed",
    "complete",
    "succeeded",
    "success",
    "done",
    "requires_action",
    "failed",
    "error",
    "cancelled",
    "canceled",
    "timed_out",
    "timeout",
}
FAILED_PROVIDER_STATUSES = {"failed", "error"}
CANCELLED_PROVIDER_STATUSES = {"cancelled", "canceled"}
TIMED_OUT_PROVIDER_STATUSES = {"timed_out", "timeout"}


def _policy() -> str:
    return POLICY_PATH.read_text(encoding="utf-8")


def _json_value(value: Any, fallback: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return fallback
    return value if value is not None else fallback


def build_listing_message(
    activity: Mapping[str, Any], catalog_snapshot: Mapping[str, Any]
) -> tuple[str, dict[str, Any]]:
    task = {
        "request_id": activity["request_id"],
        "policy_version": POLICY_VERSION,
        "mode": "read_only" if activity["action_type"] == "review_question" else "execute",
        "catalog_row_id": activity["catalog_row_id"],
        "action": activity["action_type"],
        "action_label": activity["action_label"],
        "storefronts": _json_value(activity.get("storefronts"), []),
        "approval_first": bool(activity.get("approval_first")),
        "natural_language_request": str(activity.get("instructions") or "").strip(),
        "preserve_unmentioned_fields": True,
        "catalog_snapshot": dict(catalog_snapshot),
    }
    return _task_message(task), task


def _task_message(task: Mapping[str, Any]) -> str:
    return (
        "<TDO_LISTING_SYSTEM_POLICY>\n"
        f"{_policy()}\n"
        "</TDO_LISTING_SYSTEM_POLICY>\n\n"
        "<TASK_JSON>\n"
        f"{json.dumps(task, ensure_ascii=False, indent=2, default=str)}\n"
        "</TASK_JSON>\n\n"
        "Execute this task through the connected tools and submitted sources. Return only the required JSON object."
    )


def validate_batch_task(task: Mapping[str, Any]) -> dict[str, Any]:
    """Validate the stable trust boundary used by asynchronous listing batches."""
    payload = dict(task)
    if payload.get("workflow") != "listing_batch":
        raise ValueError("workflow must be listing_batch")
    if payload.get("workflow_version") != BATCH_WORKFLOW_VERSION:
        raise ValueError(f"workflow_version must be {BATCH_WORKFLOW_VERSION}")
    if not str(payload.get("batch_id") or "").strip():
        raise ValueError("batch_id is required")
    revision = payload.get("batch_revision")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
        raise ValueError("batch_revision must be a positive integer")

    stage = str(payload.get("stage") or "")
    expected_mode = BATCH_STAGE_MODES.get(stage)
    if not expected_mode:
        raise ValueError("stage is not supported")
    if payload.get("mode") != expected_mode:
        raise ValueError(f"{stage} requires mode {expected_mode}")

    stores = payload.get("target_stores")
    if not isinstance(stores, list) or not stores:
        raise ValueError("target_stores must be a non-empty list")
    normalized_stores = [str(store).strip().lower() for store in stores]
    if any(store not in _BATCH_STOREFRONTS for store in normalized_stores):
        raise ValueError("target_stores contains an unsupported store")
    if len(set(normalized_stores)) != len(normalized_stores):
        raise ValueError("target_stores must not contain duplicates")

    style_ids = payload.get("style_ids", [])
    if not isinstance(style_ids, list) or any(
        isinstance(style_id, (dict, list)) or not str(style_id).strip()
        for style_id in style_ids
    ):
        raise ValueError("style_ids must be a list of identifiers")
    if len({str(style_id) for style_id in style_ids}) != len(style_ids):
        raise ValueError("style_ids must not contain duplicates")
    if stage in _BATCH_STAGES_REQUIRING_STYLES and not style_ids:
        raise ValueError(f"{stage} requires at least one style_id")

    line_sheet = payload.get("line_sheet", [])
    if not isinstance(line_sheet, list) or any(not isinstance(style, dict) for style in line_sheet):
        raise ValueError("line_sheet must be a list of style objects")
    line_sheet_ids = [str(style.get("style_id") or "") for style in line_sheet]
    if line_sheet_ids and (
        len(line_sheet_ids) != len(set(line_sheet_ids))
        or set(line_sheet_ids) != {str(style_id) for style_id in style_ids}
    ):
        raise ValueError("line_sheet must exactly match style_ids")
    if stage in _BATCH_STAGES_REQUIRING_STYLES and not line_sheet:
        raise ValueError(f"{stage} requires the reviewed line_sheet")

    inventory_candidates = payload.get("inventory_candidates", [])
    if stage == "inventory_discovery":
        if not isinstance(inventory_candidates, list) or not inventory_candidates:
            raise ValueError("inventory_discovery requires parsed inventory_candidates")
        if len(inventory_candidates) > 250:
            raise ValueError("inventory_discovery accepts at most 250 candidates per run")
        source_ids = {
            str(source.get("source_id")) for source in payload.get("sources", [])
            if isinstance(source, dict) and source.get("source_id")
        }
        normalized_candidates = []
        seen_candidates: set[str] = set()
        for candidate in inventory_candidates:
            if not isinstance(candidate, dict):
                raise ValueError("inventory candidate must be an object")
            candidate_id = str(candidate.get("candidate_id") or "").strip()
            sku = str(candidate.get("sku") or "").strip()
            candidate_sources = candidate.get("source_ids") or []
            if not candidate_id or not sku:
                raise ValueError("inventory candidate requires candidate_id and sku")
            if candidate_id in seen_candidates:
                raise ValueError("inventory candidate ids must be unique")
            if not isinstance(candidate_sources, list) or any(
                str(source_id) not in source_ids for source_id in candidate_sources
            ):
                raise ValueError("inventory candidate references a source outside the batch")
            seen_candidates.add(candidate_id)
            normalized_candidates.append({
                "candidate_id": candidate_id,
                "sku": sku,
                "available": candidate.get("available"),
                "source_ids": [str(source_id) for source_id in candidate_sources],
            })
        payload["inventory_candidates"] = normalized_candidates
    elif inventory_candidates:
        raise ValueError("inventory_candidates are supported only for inventory_discovery")

    if stage == "execute_listing":
        for field in ("approved_plan_hash", "approved_by", "approved_at"):
            if not str(payload.get(field) or "").strip():
                raise ValueError(f"{field} is required for execute_listing")

    action_scopes = payload.get("action_scopes", [])
    if stage in {"execute_listing", "verify_live"} and not action_scopes:
        raise ValueError(f"{stage} requires action_scopes")
    if action_scopes:
        if stage not in {"execute_listing", "verify_live"} or not isinstance(action_scopes, list):
            raise ValueError("action_scopes are supported only for execute_listing and verify_live")
        normalized_scopes = []
        seen_scopes: set[tuple[str, str, str]] = set()
        for scope in action_scopes:
            if not isinstance(scope, dict):
                raise ValueError("each action scope must be an object")
            scope_key = (
                str(scope.get("style_id") or "").strip(),
                str(scope.get("store") or "").strip().lower(),
                str(scope.get("action") or "").strip(),
            )
            if not all(scope_key) or scope_key[0] not in {str(value) for value in style_ids}:
                raise ValueError("action scope is outside the submitted styles")
            if scope_key[1] not in normalized_stores:
                raise ValueError("action scope is outside the submitted stores")
            if scope_key in seen_scopes:
                raise ValueError("action_scopes must not contain duplicates")
            seen_scopes.add(scope_key)
            normalized_scopes.append(
                {"style_id": scope_key[0], "store": scope_key[1], "action": scope_key[2]}
            )
        payload["action_scopes"] = normalized_scopes
        approved_plan = payload.get("approved_plan")
        if stage == "execute_listing":
            if not isinstance(approved_plan, list):
                raise ValueError("execute_listing requires approved_plan")
            if any(
                not isinstance(style, dict)
                or str(style.get("style_id")) not in {str(value) for value in style_ids}
                or not isinstance(style.get("proposed_actions"), list)
                or not style["proposed_actions"]
                for style in approved_plan
            ):
                raise ValueError("approved_plan contains an invalid style or empty action list")
            plan_scope = {
                (str(style.get("style_id")), str(action.get("store")), str(action.get("action")))
                for style in approved_plan if isinstance(style, dict)
                for action in style.get("proposed_actions", []) if isinstance(action, dict)
            }
            if plan_scope != seen_scopes:
                raise ValueError("approved_plan must exactly match action_scopes")

    rules = payload.get("rules")
    if rules is not None and not isinstance(rules, dict):
        raise ValueError("rules must be an object")
    payload.update(
        {
            "policy_version": POLICY_VERSION,
            "target_stores": normalized_stores,
            "style_ids": style_ids,
            "rules": {
                **(rules or {}),
                "preserve_unmentioned_fields": True,
                "never_invent_missing_facts": True,
                "require_exact_image_match": True,
                "require_live_readback": True,
            },
        }
    )
    return payload


def build_batch_listing_message(task: Mapping[str, Any]) -> tuple[str, dict[str, Any]]:
    payload = validate_batch_task(task)
    return _task_message(payload), payload


def start_batch_listing_request(
    task: Mapping[str, Any], *, idempotency_key: str
) -> dict[str, Any]:
    if not idempotency_key.strip():
        raise ValueError("idempotency_key is required")
    message, payload = build_batch_listing_message(task)
    return {
        **create_thread(message, idempotency_key=idempotency_key),
        "policy_version": POLICY_VERSION,
        "workflow_version": BATCH_WORKFLOW_VERSION,
        "request_payload": payload,
    }


def continue_batch_listing_request(
    thread_id: str,
    task: Mapping[str, Any],
    *,
    idempotency_key: str,
) -> dict[str, Any]:
    if not thread_id.strip():
        raise ValueError("thread_id is required")
    if not idempotency_key.strip():
        raise ValueError("idempotency_key is required")
    message, payload = build_batch_listing_message(task)
    return {
        **continue_thread(thread_id, message, idempotency_key=idempotency_key),
        "policy_version": POLICY_VERSION,
        "workflow_version": BATCH_WORKFLOW_VERSION,
        "request_payload": payload,
    }


def _completion_text(payload: Mapping[str, Any]) -> str:
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return ""
    message = choices[0].get("message")
    if not isinstance(message, dict):
        return ""
    content = message.get("content")
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    parts = []
    for item in content:
        if isinstance(item, str):
            parts.append(item)
        elif isinstance(item, dict) and isinstance(item.get("text"), str):
            parts.append(item["text"])
    return "\n".join(parts).strip()


def normalize_completion(payload: Mapping[str, Any]) -> dict[str, Any]:
    normalized = normalize_result(
        {
            "markdown": _completion_text(payload),
            "json": payload.get("json"),
            "usage": payload.get("usage"),
            "metadata": payload.get("metadata"),
        },
        "completed",
    )
    normalized["usage_reported"] = isinstance(payload.get("usage"), dict)
    return normalized


def start_listing_request(
    activity: Mapping[str, Any], catalog_snapshot: Mapping[str, Any]
) -> dict[str, Any]:
    message, task = build_listing_message(activity, catalog_snapshot)
    completed = create_chat_completion(
        [{"role": "user", "content": message}],
        idempotency_key=f"tdo-listing-{activity['request_id']}",
    )
    response_id = str(completed.get("id") or f"compat-{uuid.uuid4().hex}")
    return {
        "thread_id": response_id,
        "run_id": response_id,
        "provider_status": "completed",
        "request_latency_ms": completed.get("_request_latency_ms"),
        "policy_version": POLICY_VERSION,
        "request_payload": task,
        "result": normalize_completion(completed),
    }


def continue_listing_request(
    activity: Mapping[str, Any], message: str, attempt_number: int
) -> dict[str, Any]:
    continuation = (
        f"TDO OS continuation for request {activity['request_id']} under policy "
        f"version {activity.get('policy_version') or POLICY_VERSION}.\n"
        f"User response: {message.strip()}\n"
        "Continue the same scoped task. Do not expand the selected products or storefronts. "
        "Return only the required JSON object."
    )
    task = activity.get("request_payload")
    messages = [{"role": "user", "content": _task_message(task if isinstance(task, dict) else {})}]
    previous = str(activity.get("result_summary") or "").strip()
    if previous:
        messages.append({"role": "assistant", "content": previous})
    messages.append({"role": "user", "content": continuation})
    completed = create_chat_completion(
        messages,
        idempotency_key=f"tdo-listing-{activity['request_id']}-continue-{attempt_number}",
    )
    response_id = str(completed.get("id") or f"compat-{uuid.uuid4().hex}")
    return {
        "thread_id": str(activity["viktor_thread_id"]),
        "run_id": response_id,
        "provider_status": "completed",
        "request_latency_ms": completed.get("_request_latency_ms"),
        "result": normalize_completion(completed),
    }


def provider_status(payload: Mapping[str, Any]) -> str:
    return str(payload.get("status") or payload.get("state") or "unknown").lower()


def result_available(payload: Mapping[str, Any]) -> bool:
    result = payload.get("result")
    if isinstance(result, dict):
        return result.get("available") is True
    return payload.get("result_available") is True


def _json_from_markdown(markdown: str) -> dict[str, Any] | None:
    text = markdown.strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", text, flags=re.DOTALL | re.IGNORECASE)
    if fenced:
        text = fenced.group(1).strip()
    candidates = [text]
    if "{" in text and "}" in text:
        candidates.append(text[text.find("{") : text.rfind("}") + 1])
    for candidate in candidates:
        try:
            value = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict):
            return value
    return None


def normalize_result(
    result_payload: Mapping[str, Any], run_status: str
) -> dict[str, Any]:
    markdown = str(
        result_payload.get("markdown")
        or result_payload.get("content")
        or result_payload.get("answer")
        or ""
    ).strip()
    structured = result_payload.get("json")
    if isinstance(structured, str):
        structured = _json_from_markdown(structured)
    if not isinstance(structured, dict):
        structured = _json_from_markdown(markdown)

    if run_status in FAILED_PROVIDER_STATUSES:
        local_status = "failed"
    elif run_status in CANCELLED_PROVIDER_STATUSES:
        local_status = "cancelled"
    elif run_status in TIMED_OUT_PROVIDER_STATUSES:
        local_status = "timed_out"
    elif run_status == "requires_action":
        local_status = "needs_review"
    elif not structured:
        local_status = "needs_review"
    else:
        outcome = str(structured.get("outcome") or "").lower()
        local_status = {
            "completed": "completed",
            "requires_action": "needs_review",
            "partial": "partial",
            "failed": "failed",
        }.get(outcome, "needs_review")

    summary = markdown
    question = None
    if structured:
        summary = str(structured.get("summary") or markdown or "Viktor returned a structured result.")
        question = structured.get("question")
    if local_status == "needs_review" and question:
        summary = f"{summary}\n\nViktor needs: {question}".strip()

    metrics = usage_metrics(result_payload)
    return {
        "status": local_status,
        "summary": summary or "Viktor finished without a readable summary.",
        "result_json": structured,
        "requires_action_prompt": str(question or "") or None,
        **metrics,
    }


def normalize_batch_result(
    result_payload: Mapping[str, Any], run_status: str, task: Mapping[str, Any]
) -> dict[str, Any]:
    """Normalize and reject results that escape the submitted batch scope."""
    submitted = validate_batch_task(task)
    structured = result_payload.get("json")
    if isinstance(structured, str):
        structured = _json_from_markdown(structured)
    artifacts = result_payload.get("artifacts")
    if (
        submitted["stage"] == "inventory_discovery"
        and isinstance(structured, dict)
        and not isinstance(structured.get("inventory_candidates"), list)
        and isinstance(artifacts, list)
        and len(artifacts) == 1
        and isinstance(artifacts[0], dict)
    ):
        try:
            artifact_result = json.loads(download_artifact(artifacts[0], max_bytes=10 * 1024 * 1024))
        except (ViktorPublicAPIError, UnicodeDecodeError, json.JSONDecodeError):
            pass
        else:
            if isinstance(artifact_result, dict):
                result_payload = {**result_payload, "json": artifact_result}
    normalized = normalize_result(result_payload, run_status)
    if normalized["status"] in {"failed", "cancelled", "timed_out"}:
        return normalized
    result = normalized.get("result_json")
    try:
        if not isinstance(result, dict):
            raise ValueError("result must be a JSON object")
        if result.get("outcome") not in {
            "completed",
            "requires_action",
            "partial",
            "failed",
        }:
            raise ValueError("outcome is invalid")
        for field in ("stage", "batch_id", "batch_revision"):
            if str(result.get(field)) != str(submitted[field]):
                raise ValueError(f"{field} does not match the submitted task")
        for field in ("styles", "warnings", "retryable_failures"):
            if not isinstance(result.get(field), list):
                raise ValueError(f"{field} must be a list")

        scoped_styles = {str(value) for value in submitted["style_ids"]}
        returned_styles: set[str] = set()
        scoped_stores = set(submitted["target_stores"])
        for style in result["styles"]:
            if not isinstance(style, dict) or not str(style.get("style_id") or "").strip():
                raise ValueError("each style must contain style_id")
            style_id = str(style["style_id"])
            if scoped_styles and style_id not in scoped_styles:
                raise ValueError("result contains a style outside the submitted scope")
            if style_id in returned_styles:
                raise ValueError("result contains a duplicate style_id")
            returned_styles.add(style_id)
            for field in ("proposed_actions", "stores"):
                actions = style.get(field) or []
                if not isinstance(actions, list):
                    raise ValueError(f"style {field} must be a list")
                for action in actions:
                    if (
                        not isinstance(action, dict)
                        or str(action.get("store") or "").lower()
                        not in scoped_stores
                    ):
                        raise ValueError(
                            "result contains an action outside the submitted stores"
                        )

        if submitted["stage"] == "inventory_discovery":
            if result["styles"]:
                raise ValueError("inventory discovery must not return listing styles")
            result["inventory_candidates"] = _validate_inventory_candidates(
                result.get("inventory_candidates"), submitted
            )

        if submitted["stage"] in {"shopify_preflight", "prepare_listing_plan"}:
            result["styles"] = _validate_planning_styles(result["styles"], submitted)
        elif submitted["stage"] in {"execute_listing", "verify_live"}:
            _validate_execution_result(result, submitted)

        if submitted["stage"] in {"extract_line_sheet", "resolve_missing_information"}:
            result["styles"] = _validate_extracted_styles(result["styles"], submitted)

        if (
            result["outcome"] == "completed"
            and submitted["stage"] in {
                "extract_line_sheet", "resolve_missing_information", "shopify_preflight", "prepare_listing_plan",
                "execute_listing", "verify_live",
            }
            and scoped_styles
            and returned_styles != scoped_styles
        ):
            raise ValueError("completed stage must report every submitted style")
    except ValueError as exc:
        normalized.update(
            status="needs_review",
            summary=f"Viktor batch result rejected: {exc}",
            requires_action_prompt="Review the invalid Viktor result before retrying.",
            contract_error=str(exc),
        )
    return normalized


_CLASSIFICATIONS = {
    "new_style", "existing_product_additions", "already_listed", "needs_checking"
}


def _validate_inventory_candidates(value: Any, submitted: Mapping[str, Any]) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise ValueError("inventory_candidates must be a list")
    expected = {
        str(item["candidate_id"]): str(item["sku"])
        for item in submitted["inventory_candidates"]
    }
    submitted_by_id = {
        str(item["candidate_id"]): item for item in submitted["inventory_candidates"]
    }
    source_ids = {
        str(source.get("source_id")) for source in submitted.get("sources", [])
        if isinstance(source, dict) and source.get("source_id")
    }
    stores = set(submitted["target_stores"])
    returned: dict[str, dict[str, Any]] = {}
    allowed = {"already_listed", "listing_opportunity", "ambiguous_match", "lookup_failed"}
    for raw in value:
        if not isinstance(raw, dict):
            raise ValueError("inventory result must be an object")
        sku = str(raw.get("sku") or "").strip()
        candidate_id = str(raw.get("candidate_id") or "")
        status = str(raw.get("match_status") or "")
        if candidate_id not in expected or sku != expected[candidate_id] or not sku:
            raise ValueError("inventory result is outside the submitted candidate scope")
        if candidate_id in returned or status not in allowed:
            raise ValueError("inventory result has a duplicate id or invalid status")
        matches = raw.get("matches")
        if not isinstance(matches, list):
            raise ValueError("inventory result matches must be a list")
        seen_stores: set[str] = set()
        normalized_matches = []
        for match in matches:
            if not isinstance(match, dict):
                raise ValueError("inventory match must be an object")
            store = str(match.get("store") or "").strip().lower()
            if store not in stores or store in seen_stores:
                raise ValueError("inventory match store is invalid or duplicated")
            seen_stores.add(store)
            url = _nullable_text(match.get("product_url"), "product_url")
            if url is not None:
                url = _image_reference(url)
                if url.startswith("/api/"):
                    raise ValueError("inventory product_url must be public HTTP(S)")
            evidence = match.get("evidence") or []
            if not isinstance(evidence, list) or any(not isinstance(item, str) for item in evidence):
                raise ValueError("inventory match evidence must be a list of strings")
            normalized_matches.append({
                "store": store,
                "product_id": _nullable_text(match.get("product_id"), "product_id"),
                "variant_id": _nullable_text(match.get("variant_id"), "variant_id"),
                "title": _nullable_text(match.get("title"), "title"),
                "product_url": url,
                "evidence": evidence,
                "error": _nullable_text(match.get("error"), "error"),
            })
        if status == "already_listed" and not any(
            match["variant_id"] for match in normalized_matches
        ):
            raise ValueError("already_listed requires an exact Shopify variant id")
        if status == "listing_opportunity" and normalized_matches:
            raise ValueError("listing_opportunity cannot contain a match")
        candidate_sources = submitted_by_id[candidate_id].get("source_ids")
        if not isinstance(candidate_sources, list) or not candidate_sources or any(
            str(source_id) not in source_ids for source_id in candidate_sources
        ) or len({str(source_id) for source_id in candidate_sources}) != len(candidate_sources):
            raise ValueError("inventory result references a source outside the batch")
        available = submitted_by_id[candidate_id].get("available")
        if isinstance(available, (dict, list, bool)):
            raise ValueError("inventory available must be a scalar value or null")
        available = None if available is None else str(available).strip()
        returned[candidate_id] = {
            "candidate_id": candidate_id, "sku": sku, "match_status": status,
            "matches": normalized_matches,
            "error": _nullable_text(raw.get("error"), "error"),
            "available": available,
            "source_ids": [str(source_id) for source_id in candidate_sources],
        }
    if len(returned) > 250:
        raise ValueError("inventory discovery returned more than 250 candidates")
    if set(returned) != set(expected):
        raise ValueError("inventory discovery must report every submitted candidate")
    return [returned[item["candidate_id"]] for item in submitted["inventory_candidates"]]


def _validate_planning_styles(
    styles: list[Any], submitted: Mapping[str, Any]
) -> list[dict[str, Any]]:
    stores = set(submitted["target_stores"])
    normalized = []
    for raw in styles:
        classification = str(raw.get("classification") or "")
        if classification not in _CLASSIFICATIONS:
            raise ValueError("planning style classification is invalid")
        actions = raw.get("proposed_actions")
        if not isinstance(actions, list):
            raise ValueError("planning style proposed_actions must be a list")
        normalized_actions = []
        seen: set[tuple[str, str]] = set()
        for action in actions:
            store = str(action.get("store") or "").strip().lower() if isinstance(action, dict) else ""
            name = str(action.get("action") or "").strip() if isinstance(action, dict) else ""
            if not store or store not in stores or not name:
                raise ValueError("proposed action must name a submitted store and action")
            if (store, name) in seen:
                raise ValueError("proposed actions must be unique by store and action")
            seen.add((store, name))
            normalized_actions.append({**action, "store": store, "action": name})
        normalized.append({**raw, "classification": classification, "proposed_actions": normalized_actions})
    return normalized


def _validate_execution_result(result: Mapping[str, Any], submitted: Mapping[str, Any]) -> None:
    approved = {
        (str(scope["style_id"]), str(scope["store"]), str(scope["action"]))
        for scope in submitted.get("action_scopes", [])
    }
    returned: set[tuple[str, str, str]] = set()
    incomplete: set[tuple[str, str, str]] = set()
    for style in result["styles"]:
        style_id = str(style["style_id"])
        stores = style.get("stores")
        if not isinstance(stores, list):
            raise ValueError("execution style stores must be a list")
        for item in stores:
            if not isinstance(item, dict):
                raise ValueError("execution store result must be an object")
            key = (
                style_id,
                str(item.get("store") or "").strip().lower(),
                str(item.get("action") or "").strip(),
            )
            if key not in approved:
                raise ValueError("execution result contains an unapproved action scope")
            if key in returned:
                raise ValueError("execution result contains a duplicate action scope")
            if item.get("status") not in {"completed", "failed", "unapplied"}:
                raise ValueError("execution action status is invalid")
            for field in ("product_id", "live_url", "variant_ids", "verified", "evidence", "error"):
                if field not in item:
                    raise ValueError(f"execution action must contain {field}")
            if item["product_id"] is not None and not isinstance(item["product_id"], str):
                raise ValueError("execution product_id must be a string or null")
            if item["live_url"] is not None:
                live_url = _image_reference(item["live_url"])
                if live_url.startswith("/api/"):
                    raise ValueError("execution live_url must be public HTTP(S)")
            if not isinstance(item["variant_ids"], list) or any(
                not isinstance(value, str) or not value.strip() for value in item["variant_ids"]
            ):
                raise ValueError("execution variant_ids must be a list of identifiers")
            if not isinstance(item["verified"], bool) or not isinstance(item["evidence"], list):
                raise ValueError("execution verified and evidence fields are invalid")
            if item["error"] is not None and not isinstance(item["error"], str):
                raise ValueError("execution error must be a string or null")
            if item.get("status") != "completed":
                incomplete.add(key)
            if submitted["stage"] == "verify_live" and item.get("status") == "completed" and item.get("verified") is not True:
                raise ValueError("completed verification action must be verified")
            if submitted["stage"] == "verify_live" and item.get("status") == "completed":
                if not str(item.get("product_id") or "").strip():
                    raise ValueError("completed verification action requires product_id")
                if not item.get("live_url") or not item.get("evidence"):
                    raise ValueError("completed verification action requires live_url and evidence")
            returned.add(key)
    failures: set[tuple[str, str, str]] = set()
    for item in result["retryable_failures"]:
        if not isinstance(item, dict):
            raise ValueError("retryable failure must be an object")
        key = (
            str(item.get("style_id") or ""),
            str(item.get("store") or "").lower(),
            str(item.get("action") or ""),
        )
        if key not in approved:
            raise ValueError("retryable failure contains an unapproved action scope")
        if key in failures:
            raise ValueError("retryable_failures must not contain duplicates")
        failures.add(key)
    if failures - incomplete:
        raise ValueError("retryable failure must reference a returned failed or unapplied action")
    if result["outcome"] in {"completed", "partial"} and returned != approved:
        raise ValueError("completed or partial stage must report every approved action scope")
    if result["outcome"] == "completed" and incomplete:
        raise ValueError("completed stage cannot contain failed or unapplied actions")


def _nullable_text(value: Any, field: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{field} must be a string or null")
    return value.strip() or None


def _uuid_identifier(value: Any, field: str) -> str:
    try:
        return str(uuid.UUID(str(value)))
    except (ValueError, TypeError, AttributeError) as exc:
        raise ValueError(f"{field} must be a UUID") from exc


def _money(value: Any, field: str) -> str | None:
    value = _nullable_text(value, field)
    if value is None:
        return None
    try:
        amount = Decimal(value)
    except InvalidOperation as exc:
        raise ValueError(f"{field} must be a decimal string") from exc
    if not amount.is_finite() or amount < 0 or "e" in value.lower():
        raise ValueError(f"{field} must be a non-negative decimal string")
    return value


def _image_reference(value: Any) -> str:
    value = _nullable_text(value, "image url")
    if value is None:
        raise ValueError("image url is required")
    if value.startswith("/api/") and not value.startswith("//"):
        return value
    parsed = urlsplit(value)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username
        or parsed.password
    ):
        raise ValueError("image url must be public HTTP(S) or an /api/ path")
    if parsed.hostname.lower() == "localhost":
        raise ValueError("image url must not reference a private host")
    try:
        address = ipaddress.ip_address(parsed.hostname)
    except ValueError:
        return value
    if not address.is_global:
        raise ValueError("image url must not reference a private host")
    return value


def _provenance(
    value: Any, field: str, source_ids: set[str], *, required: bool = False
) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{field} must be an object")
    references: set[str] = set()

    def validate_sources(item: Any) -> None:
        if isinstance(item, dict):
            for key, child in item.items():
                if key == "source_id":
                    references.add(str(child))
                    if str(child) not in source_ids:
                        raise ValueError(f"{field} references a source outside the batch")
                if key == "source_ids":
                    if not isinstance(child, list) or any(str(v) not in source_ids for v in child):
                        raise ValueError(f"{field} references a source outside the batch")
                    references.update(str(v) for v in child)
                validate_sources(child)
        elif isinstance(item, list):
            for child in item:
                validate_sources(child)

    validate_sources(value)
    if required and not references:
        raise ValueError(f"{field} must reference a submitted source")
    return value


def _validate_extracted_styles(
    styles: list[Any], submitted: Mapping[str, Any]
) -> list[dict[str, Any]]:
    source_ids = {
        str(source.get("source_id"))
        for source in submitted.get("sources", [])
        if isinstance(source, dict) and source.get("source_id") is not None
    }
    stores = set(submitted["target_stores"])
    normalized: list[dict[str, Any]] = []
    all_variant_ids: set[str] = set()
    all_image_ids: set[str] = set()
    for raw_style in styles:
        style = dict(raw_style)
        style_id = _uuid_identifier(style["style_id"], "style_id")
        currency = _nullable_text(style.get("currency"), "currency")
        if currency is not None and not re.fullmatch(r"[A-Z]{3}", currency):
            raise ValueError("currency must be a three-letter uppercase ISO code")
        target_store = _nullable_text(style.get("target_store"), "target_store")
        if target_store is not None and target_store not in stores:
            raise ValueError("style target_store is outside the submitted stores")
        missing = style.get("missing_fields", [])
        if (
            not isinstance(missing, list)
            or any(not isinstance(value, str) or not value.strip() for value in missing)
            or len({value.strip() for value in missing}) != len(missing)
        ):
            raise ValueError("missing_fields must contain unique non-empty strings")
        variants = style.get("variants", [])
        images = style.get("images", [])
        if not isinstance(variants, list) or not isinstance(images, list):
            raise ValueError("style variants and images must be lists")

        variant_ids: set[str] = set()
        combinations: set[tuple[str | None, str | None, str | None]] = set()
        normalized_variants = []
        for raw_variant in variants:
            if not isinstance(raw_variant, dict) or not str(raw_variant.get("variant_id") or "").strip():
                raise ValueError("each variant must contain variant_id")
            variant_id = _uuid_identifier(raw_variant["variant_id"], "variant_id")
            if variant_id in variant_ids or variant_id in all_variant_ids:
                raise ValueError("style contains a duplicate variant_id")
            variant_ids.add(variant_id)
            all_variant_ids.add(variant_id)
            combination = tuple(
                _nullable_text(raw_variant.get(field), f"variant {field}")
                for field in ("sku", "color", "size")
            )
            if combination == (None, None, None) or combination in combinations:
                raise ValueError("variants must be unique actual SKU/color/size combinations")
            combinations.add(combination)
            normalized_variants.append({
                "variant_id": variant_id,
                "sku": combination[0],
                "color": combination[1],
                "size": combination[2],
                "provenance": _provenance(
                    raw_variant.get("provenance", {}), "variant provenance", source_ids,
                    required=True,
                ),
            })

        image_ids: set[str] = set()
        normalized_images = []
        for position, raw_image in enumerate(images):
            if not isinstance(raw_image, dict) or not str(raw_image.get("image_id") or "").strip():
                raise ValueError("each image must contain image_id")
            image_id = _uuid_identifier(raw_image["image_id"], "image_id")
            source_id = str(raw_image.get("source_id") or "")
            variant_id = _nullable_text(raw_image.get("variant_id"), "image variant_id")
            url = _image_reference(raw_image.get("url"))
            if image_id in image_ids or image_id in all_image_ids:
                raise ValueError("style contains a duplicate image_id")
            if source_id not in source_ids:
                raise ValueError("image references a source outside the batch")
            if variant_id is not None and variant_id not in variant_ids:
                raise ValueError("image references a variant outside its style")
            image_ids.add(image_id)
            all_image_ids.add(image_id)
            sort_order = raw_image.get("sort_order", position)
            if isinstance(sort_order, bool) or not isinstance(sort_order, int) or sort_order < 0:
                raise ValueError("image sort_order must be a non-negative integer")
            normalized_images.append({
                "image_id": image_id,
                "source_id": source_id,
                "variant_id": variant_id,
                "color": _nullable_text(raw_image.get("color"), "image color"),
                "url": url,
                "thumbnail_url": (
                    _image_reference(raw_image.get("thumbnail_url"))
                    if raw_image.get("thumbnail_url") is not None else None
                ),
                "sort_order": sort_order,
            })

        facts = {
            field: _nullable_text(style.get(field), field)
            for field in (
                "brand", "style_number", "title", "materials", "description", "measurements"
            )
        }
        prices = {
            "unit_cost": _money(style.get("unit_cost"), "unit_cost"),
            "vendor_retail": _money(style.get("vendor_retail"), "vendor_retail"),
            "approved_price": _money(style.get("approved_price"), "approved_price"),
        }
        normalized.append({
            "style_id": style_id,
            **facts,
            **prices,
            "currency": currency,
            "target_store": target_store,
            "missing_fields": [value.strip() for value in missing],
            "provenance": _provenance(
                style.get("provenance", {}), "style provenance", source_ids,
                required=any(value is not None for value in (*facts.values(), *prices.values())),
            ),
            "variants": normalized_variants,
            "images": normalized_images,
        })
    if submitted["stage"] == "resolve_missing_information":
        current = {
            str(style.get("style_id")): style for style in submitted.get("line_sheet", [])
        }
        normalized = [
            _merge_missing_style(current[style["style_id"]], style)
            for style in normalized
        ]
    return normalized


def _merge_missing_style(current: Mapping[str, Any], resolved: Mapping[str, Any]) -> dict[str, Any]:
    """Accept only evidence-backed fills; reviewed values remain authoritative."""
    missing = {str(field) for field in current.get("missing_fields", [])}
    merged = dict(resolved)
    fillable = {
        "style_number", "title", "materials", "description", "measurements",
        "vendor_retail", "currency",
    }

    def present(value: Any) -> bool:
        return value is not None and bool(str(value).strip())

    filled = False
    for field in (
        "brand", "style_number", "title", "materials", "description", "measurements",
        "unit_cost", "vendor_retail", "approved_price", "currency", "target_store",
    ):
        old_value = current.get(field)
        if field not in fillable or field not in missing or present(old_value):
            merged[field] = old_value
        elif present(merged.get(field)):
            filled = True

    resolved_variants = {
        str(variant.get("variant_id")): variant
        for variant in resolved.get("variants", [])
        if isinstance(variant, dict)
    }
    variants = []
    for current_variant in current.get("variants", []):
        variant = dict(current_variant)
        candidate = resolved_variants.get(str(variant.get("variant_id")), {})
        variant_filled = False
        for field in ("color", "size"):
            if field in missing and not present(variant.get(field)) and present(candidate.get(field)):
                variant[field] = candidate[field]
                variant_filled = True
                filled = True
        if variant_filled:
            variant["provenance"] = {
                **dict(variant.get("provenance") or {}),
                "official_resolution": candidate.get("provenance") or {},
            }
        variants.append(variant)
    merged["variants"] = variants

    if "images" in missing and not current.get("images"):
        variant_ids = {str(variant.get("variant_id")) for variant in variants}
        merged["images"] = [
            image for image in resolved.get("images", [])
            if image.get("variant_id") is None or str(image.get("variant_id")) in variant_ids
        ]
        filled = filled or bool(merged["images"])
    else:
        merged["images"] = list(current.get("images", []))

    if filled:
        merged["provenance"] = {
            **dict(current.get("provenance") or {}),
            "official_resolution": resolved.get("provenance") or {},
        }
    else:
        merged["provenance"] = dict(current.get("provenance") or {})

    remaining = []
    for field in current.get("missing_fields", []):
        if field == "color":
            has_value = any(present(variant.get("color")) for variant in variants)
        elif field == "size":
            has_value = any(present(variant.get("size")) for variant in variants)
        elif field == "images":
            has_value = bool(merged["images"])
        else:
            has_value = present(merged.get(field))
        if not has_value:
            remaining.append(field)
    merged["missing_fields"] = remaining
    return merged


def usage_metrics(payload: Mapping[str, Any]) -> dict[str, Any]:
    metadata = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
    usage = payload.get("usage") if isinstance(payload.get("usage"), dict) else {}
    if not usage and isinstance(metadata.get("usage"), dict):
        usage = metadata["usage"]

    def number(*keys: str) -> float | None:
        for source in (usage, metadata, payload):
            for key in keys:
                value = source.get(key) if isinstance(source, dict) else None
                if value is None:
                    continue
                try:
                    return float(value)
                except (TypeError, ValueError):
                    continue
        return None

    input_tokens = int(number("input_tokens", "prompt_tokens") or 0)
    output_tokens = int(number("output_tokens", "completion_tokens") or 0)
    credits = number("credits", "credits_used")
    cost_usd = number("cost_usd", "total_cost_usd")
    cost_source = "provider" if cost_usd is not None else "unavailable"
    if cost_usd is None and credits is not None and settings.VIKTOR_CREDIT_USD_RATE > 0:
        cost_usd = credits * settings.VIKTOR_CREDIT_USD_RATE
        cost_source = "credit_conversion"
    return {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "usage_reported": bool(usage),
        "credits": credits,
        "cost_usd": cost_usd,
        "cost_source": cost_source,
    }


def log_completed_call(
    *,
    activity_id: int,
    request_id: str,
    run_id: str,
    operation: str,
    duration_ms: int | None,
    metrics: Mapping[str, Any],
) -> None:
    try:
        track_ai_call(
            service="viktor_listing_queue",
            operation=operation,
            model="viktor",
            input_tokens=int(metrics.get("input_tokens") or 0),
            output_tokens=int(metrics.get("output_tokens") or 0),
            context={
                "activity_id": activity_id,
                "request_id": request_id,
                "run_id": run_id,
                "duration_ms": duration_ms,
                "credits": metrics.get("credits"),
            },
            cost_override_usd=metrics.get("cost_usd"),
            cost_source=str(metrics.get("cost_source") or "unavailable"),
        )
    except Exception as exc:
        print(f"[Viktor Listing Queue] usage logging failed: {exc}")


__all__ = [
    "BATCH_STAGE_MODES",
    "BATCH_WORKFLOW_VERSION",
    "POLICY_VERSION",
    "TERMINAL_PROVIDER_STATUSES",
    "cancel_run",
    "build_batch_listing_message",
    "continue_batch_listing_request",
    "continue_listing_request",
    "get_result",
    "get_run",
    "log_completed_call",
    "normalize_result",
    "normalize_batch_result",
    "normalize_completion",
    "provider_status",
    "result_available",
    "start_batch_listing_request",
    "start_listing_request",
    "validate_batch_task",
]
