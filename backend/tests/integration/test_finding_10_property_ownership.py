"""FINDINGS.md §10 (backend half) - any tenant can read any property.

`get_dashboard_summary` used to take `property_id` straight off the query
string and never checked it belonged to `tenant_id`. Signed in as Client B,
`prop-002` and `prop-003` (which exist only for tenant-a) returned `200 OK`
with tenant-a's real revenue.

The ownership check resolves the property against `(id, tenant_id)` directly
against the `properties` table (via this lane's own engine, independent of
L1's database pool), so these tests do not depend on L1 landing: an unowned
id must 404 regardless of whether the revenue *figures* are correct yet.
"""

import pytest

from tests.conftest import OWNED, TENANT_A, TENANT_B

pytestmark = pytest.mark.integration

ALL_PROPERTIES = {"prop-001", "prop-002", "prop-003", "prop-004", "prop-005"}


@pytest.mark.parametrize("prop_id", sorted(ALL_PROPERTIES - OWNED[TENANT_B]))
async def test_finding_10_client_b_gets_404_for_properties_it_does_not_own(asgi_b, prop_id):
    r = await asgi_b.get(f"/api/v1/dashboard/summary?property_id={prop_id}")
    assert r.status_code == 404, f"{prop_id}: expected 404, got {r.status_code}: {r.text}"


@pytest.mark.parametrize("prop_id", sorted(ALL_PROPERTIES - OWNED[TENANT_A]))
async def test_finding_10_client_a_gets_404_for_properties_it_does_not_own(asgi_a, prop_id):
    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={prop_id}")
    assert r.status_code == 404, f"{prop_id}: expected 404, got {r.status_code}: {r.text}"


@pytest.mark.parametrize("prop_id", sorted(OWNED[TENANT_A]))
async def test_finding_10_client_a_gets_200_for_every_owned_property(asgi_a, prop_id):
    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={prop_id}")
    assert r.status_code == 200, f"{prop_id}: expected 200, got {r.status_code}: {r.text}"
    assert r.json()["property_id"] == prop_id


@pytest.mark.parametrize("prop_id", sorted(OWNED[TENANT_B]))
async def test_finding_10_client_b_gets_200_for_every_owned_property(asgi_b, prop_id):
    r = await asgi_b.get(f"/api/v1/dashboard/summary?property_id={prop_id}")
    assert r.status_code == 200, f"{prop_id}: expected 200, got {r.status_code}: {r.text}"
    assert r.json()["property_id"] == prop_id


async def test_finding_10_unknown_property_id_also_404s(asgi_a):
    r = await asgi_a.get("/api/v1/dashboard/summary?property_id=prop-does-not-exist")
    assert r.status_code == 404


async def test_finding_10_a_404_leaves_no_redis_key_behind(asgi_b, redis_client):
    """§1's belt-and-braces requirement extended to §10: a rejected, unowned
    property must never populate the cache."""
    unowned = sorted(ALL_PROPERTIES - OWNED[TENANT_B])[0]

    r = await asgi_b.get(f"/api/v1/dashboard/summary?property_id={unowned}")
    assert r.status_code == 404

    keys = await redis_client.keys("*")
    assert f"revenue:tenant-b:{unowned}" not in keys
    assert not any(unowned in k for k in keys), keys
