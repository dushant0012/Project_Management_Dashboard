"""Small Viktor API client used by the Listing Queue only."""

from __future__ import annotations

from time import perf_counter, sleep
from typing import Any
from urllib.parse import urlparse

import requests

from config import settings


class ViktorPublicAPIError(RuntimeError):
    def __init__(self, message: str, *, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


def _base_url() -> str:
    return str(
        settings.VIKTOR_API_BASE_URL or "https://api.viktor.com/api/public/v1"
    ).rstrip("/")


def _compat_base_url() -> str:
    configured = str(settings.VIKTOR_COMPAT_BASE_URL or "").strip().rstrip("/")
    if configured:
        return configured
    public = _base_url()
    suffix = "/api/public/v1"
    if public.endswith(suffix):
        return public[: -len(suffix)] + "/api/compat/v1"
    raise ViktorPublicAPIError("Set VIKTOR_COMPAT_BASE_URL for Viktor token reporting")


def _headers(idempotency_key: str | None = None) -> dict[str, str]:
    if not settings.VIKTOR_API_KEY:
        raise ViktorPublicAPIError("VIKTOR_API_KEY is not configured")
    headers = {
        "Authorization": f"Bearer {settings.VIKTOR_API_KEY}",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key
    return headers


def _error_message(response: requests.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return response.text.strip() or f"HTTP {response.status_code}"
    if isinstance(payload, dict):
        detail = payload.get("detail")
        if isinstance(detail, dict):
            return str(detail.get("message") or detail.get("error") or detail)
        if isinstance(detail, list):
            messages = []
            for item in detail[:10]:
                if not isinstance(item, dict):
                    messages.append(str(item))
                    continue
                location = ".".join(str(value) for value in item.get("loc") or [])
                message = str(item.get("msg") or item.get("type") or "Validation failed")
                messages.append(f"{location}: {message}" if location else message)
            return "; ".join(messages) or f"HTTP {response.status_code}"
        return str(payload.get("message") or payload.get("error") or detail or payload)
    return str(payload)


def _request(
    method: str,
    path: str,
    *,
    payload: dict[str, Any] | None = None,
    params: dict[str, str] | None = None,
    idempotency_key: str | None = None,
    base_url: str | None = None,
    timeout_seconds: int | None = None,
) -> tuple[dict[str, Any], int]:
    started = perf_counter()
    response: requests.Response | None = None
    for attempt in range(3):
        try:
            response = requests.request(
                method,
                f"{base_url or _base_url()}{path}",
                headers=_headers(idempotency_key),
                json=payload,
                params=params,
                timeout=max(
                    30,
                    int(timeout_seconds or settings.VIKTOR_ASSISTANT_TIMEOUT_SECONDS),
                ),
            )
        except requests.RequestException as exc:
            if attempt == 2:
                raise ViktorPublicAPIError(f"Viktor API request failed: {exc}") from exc
            sleep(attempt + 1)
            continue
        if response.status_code != 429 or attempt == 2:
            break
        try:
            retry_after = float(response.headers.get("Retry-After", "1"))
        except ValueError:
            retry_after = 1
        sleep(max(1, min(retry_after, 10)))

    if response is None:
        raise ViktorPublicAPIError("Viktor API request did not return a response")
    latency_ms = round((perf_counter() - started) * 1000)
    if response.status_code >= 400:
        raise ViktorPublicAPIError(
            _error_message(response), status_code=response.status_code
        )
    try:
        data = response.json()
    except ValueError as exc:
        raise ViktorPublicAPIError("Viktor returned an invalid JSON response") from exc
    if not isinstance(data, dict):
        raise ViktorPublicAPIError("Viktor returned an unexpected response")
    return data, latency_ms


def create_chat_completion(
    messages: list[dict[str, str]],
    *,
    idempotency_key: str,
    timeout_seconds: int | None = None,
) -> dict[str, Any]:
    """Run Viktor synchronously through the endpoint that reports token usage."""
    payload, latency_ms = _request(
        "POST",
        "/chat/completions",
        payload={"model": settings.VIKTOR_CHAT_MODEL, "messages": messages},
        idempotency_key=idempotency_key,
        base_url=_compat_base_url(),
        timeout_seconds=timeout_seconds,
    )
    payload["_request_latency_ms"] = latency_ms
    return payload


def _run_ids(payload: dict[str, Any]) -> tuple[str, str]:
    thread = payload.get("thread") if isinstance(payload.get("thread"), dict) else {}
    run = payload.get("run") if isinstance(payload.get("run"), dict) else {}
    thread_id = str(
        payload.get("thread_id") or payload.get("id") or thread.get("id") or ""
    )
    run_id = str(payload.get("run_id") or run.get("id") or "")
    if not thread_id or not run_id:
        raise ViktorPublicAPIError("Viktor did not return a thread and run id")
    return thread_id, run_id


def create_thread(
    message: str, *, idempotency_key: str, speed: str = "smarter"
) -> dict[str, Any]:
    payload, latency_ms = _request(
        "POST",
        "/threads",
        payload={"message": message, "speed": speed},
        idempotency_key=idempotency_key,
    )
    thread_id, run_id = _run_ids(payload)
    nested_run = payload.get("run") if isinstance(payload.get("run"), dict) else {}
    return {
        "thread_id": thread_id,
        "run_id": run_id,
        "provider_status": str(nested_run.get("status") or payload.get("status") or "queued"),
        "request_latency_ms": latency_ms,
        "raw": payload,
    }


def continue_thread(
    thread_id: str,
    message: str,
    *,
    idempotency_key: str,
) -> dict[str, Any]:
    payload, latency_ms = _request(
        "POST",
        f"/threads/{thread_id}/messages",
        payload={"message": message},
        idempotency_key=idempotency_key,
    )
    nested_run = payload.get("run") if isinstance(payload.get("run"), dict) else {}
    run_id = str(payload.get("run_id") or nested_run.get("id") or "")
    if not run_id:
        raise ViktorPublicAPIError("Viktor did not return a continuation run id")
    return {
        "thread_id": thread_id,
        "run_id": run_id,
        "provider_status": str(
            nested_run.get("status") or payload.get("status") or "queued"
        ),
        "request_latency_ms": latency_ms,
        "raw": payload,
    }


def get_run(run_id: str) -> dict[str, Any]:
    payload, latency_ms = _request("GET", f"/runs/{run_id}")
    payload["_request_latency_ms"] = latency_ms
    return payload


def get_result(run_id: str) -> dict[str, Any]:
    payload, latency_ms = _request("GET", f"/runs/{run_id}/result")
    payload["_request_latency_ms"] = latency_ms
    return payload


def get_credits() -> dict[str, Any]:
    payload, latency_ms = _request("GET", "/credits")
    payload["_request_latency_ms"] = latency_ms
    return payload


def get_usage_summary(period: str, timezone_name: str) -> dict[str, Any]:
    payload, latency_ms = _request(
        "GET",
        "/usage/summary",
        params={"period": period, "timezone": timezone_name},
    )
    payload["_request_latency_ms"] = latency_ms
    return payload


def get_usage_daily(period: str, timezone_name: str) -> dict[str, Any]:
    payload, latency_ms = _request(
        "GET",
        "/usage/daily",
        params={"period": period, "timezone": timezone_name},
    )
    payload["_request_latency_ms"] = latency_ms
    return payload


def cancel_run(run_id: str) -> dict[str, Any]:
    payload, latency_ms = _request("POST", f"/runs/{run_id}/cancel", payload={})
    payload["_request_latency_ms"] = latency_ms
    return payload


def run_script(
    code: str,
    *,
    idempotency_key: str,
    timeout_seconds: int = 600,
) -> dict[str, Any]:
    """Execute one Viktor sandbox stage and wait for its terminal result."""
    timeout_seconds = max(1, min(int(timeout_seconds), 600))
    payload, _ = _request(
        "POST",
        "/scripts/runs",
        payload={
            "code": code,
            "timeout_seconds": timeout_seconds,
            "wait_seconds": min(timeout_seconds, 120),
        },
        idempotency_key=idempotency_key,
        timeout_seconds=min(timeout_seconds + 30, 630),
    )
    run_id = str(payload.get("id") or "")
    if not run_id:
        raise ViktorPublicAPIError("Viktor did not return a script run id")
    deadline = perf_counter() + timeout_seconds + 30
    while str(payload.get("status") or "") in {"queued", "pending", "running", "in_progress"}:
        if perf_counter() >= deadline:
            raise ViktorPublicAPIError("Viktor script did not finish before the client timeout")
        sleep(2)
        try:
            payload, _ = _request(
                "GET",
                f"/scripts/runs/{run_id}",
                timeout_seconds=30,
            )
        except ViktorPublicAPIError as exc:
            if exc.status_code is not None or perf_counter() >= deadline:
                raise
            continue
    if payload.get("status") != "completed" or int((payload.get("result") or {}).get("exit_code", 1)):
        error = payload.get("error") or {}
        stderr = str((payload.get("result") or {}).get("stderr") or "").strip()
        message_value = (error.get("message") or error.get("code")) if isinstance(error, dict) else error
        message = str(message_value or "").strip()
        if "gateway returned 429" in stderr.casefold() or "platform rate limit" in stderr.casefold():
            raise ViktorPublicAPIError(
                "Viktor integration gateway is rate-limited (HTTP 429); retry this stage in a few minutes"
            )
        raise ViktorPublicAPIError(
            stderr or message or f"Viktor script {run_id} ended with status {payload.get('status') or 'unknown'}"
        )
    return payload


def download_artifact(artifact: dict[str, Any], *, max_bytes: int) -> bytes:
    """Download a Viktor script artifact after validating its signed URL and size."""
    token = str(artifact.get("id") or "")
    if not token:
        raise ViktorPublicAPIError("Viktor artifact has no file token")
    payload, _ = _request("GET", f"/files/{token}/download-url", timeout_seconds=30)
    url = str(payload.get("url") or "")
    parsed = urlparse(url)
    base = urlparse(_base_url())
    if parsed.scheme != "https" or parsed.hostname != base.hostname:
        raise ViktorPublicAPIError("Viktor returned an invalid artifact URL")
    for attempt in range(3):
        try:
            with requests.get(url, timeout=60, stream=True) as response:
                response.raise_for_status()
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_content(64 * 1024):
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > max_bytes:
                        raise ViktorPublicAPIError("Viktor artifact exceeds the allowed size")
                    chunks.append(chunk)
                return b"".join(chunks)
        except requests.RequestException as exc:
            if attempt == 2:
                raise ViktorPublicAPIError(f"Viktor artifact download failed: {exc}") from exc
            sleep(attempt + 1)
    raise ViktorPublicAPIError("Viktor artifact download did not return a response")
