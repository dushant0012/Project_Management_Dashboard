"""OpenAI-first chat completions with DeepSeek fallback."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from config import BACKEND_DIR, PROJECT_ROOT, settings

try:
    import openai
    OPENAI_SDK_AVAILABLE = True
except ImportError:
    openai = None
    OPENAI_SDK_AVAILABLE = False


def is_llm_configured() -> bool:
    return OPENAI_SDK_AVAILABLE and bool(
        settings.OPENAI_API_KEY or _env_value("DEEPSEEK_API_KEY") or settings.DEEPSEEK_API_KEY
    )


def _env_value(name: str) -> str:
    value = os.getenv(name) or getattr(settings, name, "")
    if value:
        return value
    for env_path in (BACKEND_DIR / ".env", PROJECT_ROOT / ".env"):
        file_value = _env_file_value(env_path, name)
        if file_value:
            return file_value
    return ""


def _env_file_value(env_path: Path, name: str) -> str:
    try:
        if not env_path.exists():
            return ""
        prefix = f"{name}="
        for line in env_path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or not stripped.startswith(prefix):
                continue
            return stripped[len(prefix):].strip().strip('"').strip("'")
    except Exception:
        return ""
    return ""


def _deepseek_model_for(openai_model: str | None) -> str:
    if openai_model == settings.OPENAI_MODEL_INSIGHTS:
        return settings.DEEPSEEK_MODEL_INSIGHTS
    return settings.DEEPSEEK_MODEL


def chat_completion_with_fallback(
    *,
    model: str,
    operation: str,
    openai_timeout: float | None = None,
    deepseek_timeout: float | None = None,
    **kwargs: Any,
):
    """Call OpenAI first; if it is unavailable or errors, retry on DeepSeek.

    DeepSeek is OpenAI-compatible, so callers can keep using the same chat
    completion payload. The returned response gets a lightweight `_provider`
    attribute for logs/debugging.
    """
    if not OPENAI_SDK_AVAILABLE:
        raise RuntimeError("openai package not installed. Run: pip install openai")

    last_error: Exception | None = None

    if settings.OPENAI_API_KEY:
        try:
            client_kwargs: dict[str, Any] = {"api_key": settings.OPENAI_API_KEY}
            if openai_timeout is not None:
                client_kwargs["timeout"] = openai_timeout
            client = openai.OpenAI(**client_kwargs)
            response = client.chat.completions.create(model=model, **kwargs)
            try:
                setattr(response, "_provider", "openai")
            except Exception:
                pass
            return response
        except Exception as exc:
            last_error = exc
            print(f"[LLM] OpenAI failed for {operation}; falling back to DeepSeek: {exc}")

    deepseek_api_key = _env_value("DEEPSEEK_API_KEY")
    if deepseek_api_key:
        try:
            client_kwargs = {
                "api_key": deepseek_api_key,
                "base_url": _env_value("DEEPSEEK_BASE_URL") or settings.DEEPSEEK_BASE_URL,
            }
            if deepseek_timeout is not None:
                client_kwargs["timeout"] = deepseek_timeout
            client = openai.OpenAI(**client_kwargs)
            response = client.chat.completions.create(
                model=_deepseek_model_for(model),
                **kwargs,
            )
            try:
                setattr(response, "_provider", "deepseek")
            except Exception:
                pass
            return response
        except Exception as exc:
            if last_error:
                raise RuntimeError(f"OpenAI failed: {last_error}; DeepSeek failed: {exc}") from exc
            raise

    if last_error:
        raise RuntimeError(f"OpenAI failed and DEEPSEEK_API_KEY is not set: {last_error}") from last_error
    raise RuntimeError("Neither OPENAI_API_KEY nor DEEPSEEK_API_KEY is set in .env")
