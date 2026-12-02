"""
Redis caching layer — optional, degrades gracefully if Redis is unavailable.

TTL Strategy:
- Customer Service data: TTL = FRESHDESK_SYNC_INTERVAL (default 1h)
  Rationale: Cache expires when next sync happens, ensuring fresh data
- Other data: TTL = REDIS_TTL (default 5 min)
"""
import json
import time
from typing import Any, Optional
from config import settings

_redis = None
# After a failed Redis call, skip it until this time so a down server does not
# add a connect timeout to every products request. The in-memory fallback
# answers those requests immediately.
_redis_retry_at = 0.0
_REDIS_BACKOFF_SECONDS = 60.0
# key -> (expires_at_epoch, value). The fallback used to keep values forever,
# so a missing Redis turned every TTL into a permanent cache.
_in_memory_fallback: dict[str, tuple[float, Any]] = {}
_MEMORY_CACHE_LIMIT = 400


def _mark_redis_down() -> None:
    global _redis_retry_at
    _redis_retry_at = time.time() + _REDIS_BACKOFF_SECONDS


def init_redis():
    """Connect to Redis. Called during app startup.

    The client is published only after ping succeeds. Assigning it first left
    a dead client in place when Redis was down, and every later get/set waited
    out the socket timeout before using memory.
    """
    global _redis
    import redis
    client = redis.from_url(
        settings.REDIS_URL,
        decode_responses=True,
        socket_connect_timeout=0.25,
        socket_timeout=0.75,
    )
    try:
        client.ping()
    except Exception:
        _redis = None
        _mark_redis_down()
        try:
            client.close()
        except Exception:
            pass
        raise
    _redis = client


def close_redis():
    """Close Redis connection."""
    global _redis
    if _redis:
        _redis.close()
        _redis = None


def get_redis():
    """Return the Redis client, or None when it is down or backing off."""
    if _redis is None or time.time() < _redis_retry_at:
        return None
    return _redis


def _memory_get(key: str) -> Optional[Any]:
    item = _in_memory_fallback.get(key)
    if not item:
        return None
    expires_at, value = item
    if expires_at <= time.time():
        _in_memory_fallback.pop(key, None)
        return None
    return value


def _memory_set(key: str, value: Any, ttl: int) -> None:
    if len(_in_memory_fallback) >= _MEMORY_CACHE_LIMIT:
        now = time.time()
        expired = [name for name, (expires_at, _value) in _in_memory_fallback.items() if expires_at <= now]
        for name in expired:
            _in_memory_fallback.pop(name, None)
        if len(_in_memory_fallback) >= _MEMORY_CACHE_LIMIT:
            oldest = min(_in_memory_fallback, key=lambda name: _in_memory_fallback[name][0])
            _in_memory_fallback.pop(oldest, None)
    _in_memory_fallback[key] = (time.time() + max(int(ttl), 1), value)


def _ttl_for(key: str, ttl: int | None) -> int:
    if ttl is not None:
        return ttl
    if key.startswith("cs:"):
        return settings.FRESHDESK_SYNC_INTERVAL
    return settings.REDIS_TTL


def cache_get(key: str) -> Optional[Any]:
    """Get a JSON-serialized value from cache. Returns None on miss or error."""
    r = get_redis()
    if not r:
        return _memory_get(key)
    try:
        raw = r.get(key)
        return json.loads(raw) if raw else None
    except Exception:
        _mark_redis_down()
        return _memory_get(key)


def cache_set(key: str, value: Any, ttl: int | None = None):
    """
    Store a JSON-serializable value in cache.
    
    TTL selection:
    - If ttl is explicitly provided, use it
    - If key starts with 'cs:', use FRESHDESK_SYNC_INTERVAL (aligns with sync)
    - Otherwise use REDIS_TTL (default 5 min)
    """
    chosen_ttl = _ttl_for(key, ttl)
    r = get_redis()
    if not r:
        _memory_set(key, value, chosen_ttl)
        return
    try:
        r.set(key, json.dumps(value, default=str), ex=chosen_ttl)
    except Exception:
        _mark_redis_down()
        _memory_set(key, value, chosen_ttl)


def cache_delete(key: str):
    """Delete a cache key."""
    if key in _in_memory_fallback:
        try:
            del _in_memory_fallback[key]
        except Exception:
            pass
    r = get_redis()
    if not r:
        return
    try:
        r.delete(key)
    except Exception:
        _mark_redis_down()


def cache_delete_pattern(pattern: str):
    """Delete all keys matching a pattern (e.g. 'products:*')."""
    import fnmatch
    keys_to_del = [k for k in _in_memory_fallback.keys() if fnmatch.fnmatch(k, pattern)]
    for k in keys_to_del:
        try:
            del _in_memory_fallback[k]
        except Exception:
            pass
    r = get_redis()
    if not r:
        return
    try:
        keys = list(r.scan_iter(match=pattern, count=200))
        if keys:
            r.delete(*keys)
    except Exception:
        _mark_redis_down()

def cache_flushdb():
    """Flush the current Redis DB and clear the in-memory fallback cache."""
    _in_memory_fallback.clear()
    r = get_redis()
    if not r:
        return False
    r.flushdb()
    return True