import asyncio
import json
import logging
import os
from typing import Any, Dict, Optional

import redis.asyncio as redis

logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = 300

# The Redis client is created lazily and re-created whenever the running
# event loop changes (e.g. between test functions, each of which gets its own
# loop under pytest-asyncio's default function-scoped loop). A connection
# pool bound to a closed loop raises "Event loop is closed" on next use, so we
# guard against that here rather than holding a single module-level instance
# tied to whichever loop happened to be running at import time.
_redis_client: Optional[redis.Redis] = None
_redis_client_loop: Optional[asyncio.AbstractEventLoop] = None


def _get_redis_client() -> redis.Redis:
    global _redis_client, _redis_client_loop
    loop = asyncio.get_running_loop()
    if _redis_client is None or _redis_client_loop is not loop:
        _redis_client = redis.Redis.from_url(os.getenv("REDIS_URL", "redis://localhost:6379/0"))
        _redis_client_loop = loop
    return _redis_client


def _cache_key(tenant_id: str, property_id: str) -> str:
    """Cache keys must be namespaced by tenant first.

    Property ids are not globally unique (schema.sql: PRIMARY KEY (id, tenant_id),
    and the seed data deliberately reuses ids such as `prop-001` across tenants),
    so a key built from `property_id` alone lets one tenant's cached payload be
    served to another tenant.
    """
    return f"revenue:{tenant_id}:{property_id}"


async def get_revenue_summary(property_id: str, tenant_id: str) -> Dict[str, Any]:
    """
    Fetches revenue summary, utilizing caching to improve performance.
    """
    client = _get_redis_client()
    cache_key = _cache_key(tenant_id, property_id)

    # Try to get from cache
    cached = await client.get(cache_key)
    if cached:
        payload = json.loads(cached)
        # Belt and braces: even under the correct, tenant-namespaced key,
        # never trust a payload whose embedded tenant_id does not match the
        # caller. This is what protects against a key written under the old,
        # unscoped scheme (or any other future mix-up) ever being served to a
        # tenant it does not belong to.
        if payload.get("tenant_id") == tenant_id:
            return payload
        logger.warning(
            "Cache payload tenant mismatch for key %s (expected tenant_id=%s, got %s) - "
            "ignoring stale/foreign entry and recomputing",
            cache_key,
            tenant_id,
            payload.get("tenant_id"),
        )

    # Revenue calculation is delegated to the reservation service.
    from app.services.reservations import calculate_total_revenue

    # Calculate revenue
    result = await calculate_total_revenue(property_id, tenant_id)

    # Cache the result for 5 minutes
    await client.set(cache_key, json.dumps(result), ex=CACHE_TTL_SECONDS)

    return result


async def invalidate_revenue_cache(property_id: str, tenant_id: str) -> bool:
    """Bust the cached revenue summary for one (tenant, property) pair.

    Call this whenever a reservation for the pair is created, amended, or
    deleted so a stale total is not served for the remainder of the TTL.
    Returns True if a key was actually removed.
    """
    client = _get_redis_client()
    deleted = await client.delete(_cache_key(tenant_id, property_id))
    return bool(deleted)
