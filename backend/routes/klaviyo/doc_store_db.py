"""
DEPRECATED — retained only as an empty placeholder.

The dashboard now reads WDO / KOS / IM engagement data live from the Google
Sheet (see routes/klaviyo/klaviyo.py :: get_messaging_engagement). The old
hardcoded DOC_STORE_METRICS override was removed on 2026-07-23, making the
sheet the single source of truth.

This file is safe to delete entirely. It is kept here only so that any stray
import degrades gracefully instead of raising ImportError.
"""

# Intentionally empty. Do not repopulate — the Google Sheet is the source of truth.
DOC_STORE_METRICS: dict = {}
