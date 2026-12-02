"""
Centralized AI completion utility with automatic DeepSeek fallback.
"""
from __future__ import annotations

import logging
import time
from typing import Any, Dict, List, Optional
from openai import OpenAI
from config import settings

logger = logging.getLogger("ai_utils")

# Lazy clients
_openai_client: OpenAI | None = None
_deepseek_client: OpenAI | None = None


def get_openai_client() -> OpenAI:
    global _openai_client
    if _openai_client is None:
        _openai_client = OpenAI(
            api_key=settings.OPENAI_API_KEY or "missing-key",
            timeout=60.0
        )
    return _openai_client


def get_deepseek_client() -> OpenAI:
    global _deepseek_client
    if _deepseek_client is None:
        base_url = settings.DEEPSEEK_BASE_URL or "https://api.deepseek.com"
        api_key = settings.DEEPSEEK_API_KEY or "missing-key"
        _deepseek_client = OpenAI(
            api_key=api_key,
            base_url=base_url,
            timeout=60.0
        )
    return _deepseek_client


def call_llm_with_fallback(
    messages: list[dict[str, str]],
    model: str | None = None,
    temperature: float = 0.3,
    max_tokens: int | None = None,
    timeout: float | None = None,
    response_format: dict[str, str] | None = None,
    is_insights: bool = False,
) -> Any:
    """
    Executes a chat completion call using OpenAI.
    If the call fails due to any exception, automatically fails over to DeepSeek.
    """
    primary_model = model or settings.OPENAI_MODEL or "gpt-4o-mini"
    
    # Determine the fallback model
    if is_insights or (model and ("insight" in model.lower() or "gpt-4o" in model.lower() and "mini" not in model.lower())):
        fallback_model = settings.DEEPSEEK_MODEL_INSIGHTS or "deepseek-chat"
    else:
        fallback_model = settings.DEEPSEEK_MODEL or "deepseek-chat"

    # Set up common arguments
    kwargs: dict[str, Any] = {
        "messages": messages,
        "temperature": temperature,
    }
    if max_tokens is not None:
        kwargs["max_tokens"] = max_tokens
    if timeout is not None:
        kwargs["timeout"] = timeout
    if response_format is not None:
        kwargs["response_format"] = response_format

    # Attempt OpenAI call
    try:
        client = get_openai_client()
        logger.info(f"Attempting LLM call via OpenAI using model: {primary_model}")
        return client.chat.completions.create(
            model=primary_model,
            **kwargs
        )
    except Exception as e:
        logger.warning(
            f"OpenAI call failed for model {primary_model}: {e}. "
            f"Automatically falling back to DeepSeek using model {fallback_model}..."
        )
        
        # Attempt DeepSeek call
        try:
            client_ds = get_deepseek_client()
            logger.info(f"Executing DeepSeek fallback call using model: {fallback_model}")
            return client_ds.chat.completions.create(
                model=fallback_model,
                **kwargs
            )
        except Exception as ds_err:
            logger.error(f"DeepSeek fallback call also failed: {ds_err}")
            # Re-raise original OpenAI exception to preserve context, or raise combined
            raise RuntimeError(
                f"Both OpenAI and DeepSeek fallback failed.\n"
                f"OpenAI Error: {e}\n"
                f"DeepSeek Error: {ds_err}"
            ) from e
