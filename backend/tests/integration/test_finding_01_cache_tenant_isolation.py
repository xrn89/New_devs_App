"""FINDINGS.md §1 - cross-tenant cache leak.

`cache.py` used to key Redis by `revenue:{property_id}` alone. Property ids are
not globally unique (schema.sql: PRIMARY KEY (id, tenant_id); the seed data
deliberately reuses `prop-001` across `tenant-a` and `tenant-b`), so whichever
tenant asked first populated the shared key and the other tenant was served
that payload - foreign tenant_id and all - for the rest of the TTL.

These tests pin three behaviours: (1) the Redis key is namespaced by tenant,
(2) a payload whose embedded tenant_id does not match the caller is rejected
rather than served even if it sits under the "correct" key, and (3) an
invalidation helper exists and actually removes the key.

All three only require that the /dashboard/summary round trip tags its cache
entries with the caller's tenant_id - which the mock fallback in
reservations.py already does today - so none of this depends on L1 landing.
"""

import json

import pytest

pytestmark = pytest.mark.integration

PROP = "prop-001"  # owned by both tenant-a and tenant-b (see seed.sql)


async def test_finding_01_cache_key_is_namespaced_by_tenant(asgi_a, redis_client):
    """A request from tenant-a must populate a tenant-scoped key, not a bare
    `revenue:{property_id}` key."""
    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r.status_code == 200, r.text

    keys = await redis_client.keys("*")
    assert f"revenue:tenant-a:{PROP}" in keys, keys
    assert f"revenue:{PROP}" not in keys, "unscoped legacy key must never be written"


async def test_finding_01_tenant_b_does_not_receive_tenant_a_cache_entry(asgi_a, asgi_b, redis_client):
    """Both tenants own a `prop-001` (see seed.sql). Requesting it as tenant-a
    then as tenant-b must not serve tenant-b tenant-a's cached payload: each
    tenant must get its own cache entry, tagged with its own tenant_id."""
    r_a = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r_a.status_code == 200, r_a.text

    r_b = await asgi_b.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r_b.status_code == 200, r_b.text

    # Separate cache entries must exist for each tenant.
    keys = set(await redis_client.keys("*"))
    assert f"revenue:tenant-a:{PROP}" in keys
    assert f"revenue:tenant-b:{PROP}" in keys

    raw_a = await redis_client.get(f"revenue:tenant-a:{PROP}")
    raw_b = await redis_client.get(f"revenue:tenant-b:{PROP}")
    payload_a = json.loads(raw_a)
    payload_b = json.loads(raw_b)

    # Each cached payload must carry the tenant it actually belongs to.
    assert payload_a["tenant_id"] == "tenant-a"
    assert payload_b["tenant_id"] == "tenant-b"


async def test_finding_01_mismatched_cached_tenant_id_is_rejected_not_served(asgi_a, redis_client):
    """Plant a payload directly in Redis under tenant-a's key but tagged with
    tenant-b's id (e.g. a stale entry written under the old unscoped scheme
    that happened to collide, or any other future mix-up). The endpoint must
    detect the mismatch and recompute rather than serve the foreign payload."""
    poisoned = {
        "property_id": PROP,
        "tenant_id": "tenant-b",
        "total": "999999.000",
        "currency": "USD",
        "count": 999,
    }
    await redis_client.set(f"revenue:tenant-a:{PROP}", json.dumps(poisoned))

    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r.status_code == 200, r.text
    body = r.json()

    # The response must belong to the caller's tenant, never the planted one.
    assert body["property_id"] == PROP
    assert body["total_revenue"] != "999999.000"
    assert body["reservations_count"] != 999


async def test_finding_01_invalidation_helper_removes_the_key(asgi_a, redis_client):
    from app.services.cache import invalidate_revenue_cache

    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r.status_code == 200, r.text

    assert await redis_client.get(f"revenue:tenant-a:{PROP}") is not None

    removed = await invalidate_revenue_cache(PROP, "tenant-a")
    assert removed is True

    assert await redis_client.get(f"revenue:tenant-a:{PROP}") is None


async def test_finding_01_invalidation_helper_is_a_noop_for_missing_key(redis_client):
    from app.services.cache import invalidate_revenue_cache

    removed = await invalidate_revenue_cache("prop-999", "tenant-a")
    assert removed is False
