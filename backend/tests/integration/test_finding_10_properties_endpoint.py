"""FINDINGS.md §10 (the missing endpoint) - GET /api/v1/properties.

The endpoint did not exist at all; the frontend hardcoded a property list
(tenant-a's names, offered to every tenant) because of it. This lane adds a
tenant-scoped `GET /api/v1/properties` that returns only the caller's own
properties, under their own names.
"""

import pytest

from tests.conftest import OWNED, TENANT_A, TENANT_B

pytestmark = pytest.mark.integration


async def test_finding_10_properties_endpoint_returns_only_tenant_a_properties(asgi_a):
    r = await asgi_a.get("/api/v1/properties")
    assert r.status_code == 200, r.text
    body = r.json()
    ids = {p["id"] for p in body["properties"]}
    assert ids == OWNED[TENANT_A]


async def test_finding_10_properties_endpoint_returns_only_tenant_b_properties(asgi_b):
    r = await asgi_b.get("/api/v1/properties")
    assert r.status_code == 200, r.text
    body = r.json()
    ids = {p["id"] for p in body["properties"]}
    assert ids == OWNED[TENANT_B]


async def test_finding_10_shared_property_id_has_different_names_per_tenant(asgi_a, asgi_b):
    """Both tenants own a `prop-001`, but under different names (seed.sql)."""
    r_a = await asgi_a.get("/api/v1/properties")
    r_b = await asgi_b.get("/api/v1/properties")

    name_a = next(p["name"] for p in r_a.json()["properties"] if p["id"] == "prop-001")
    name_b = next(p["name"] for p in r_b.json()["properties"] if p["id"] == "prop-001")

    assert name_a == "Beach House Alpha"
    assert name_b == "Mountain Lodge Beta"
    assert name_a != name_b


async def test_finding_10_properties_response_shape(asgi_a):
    r = await asgi_a.get("/api/v1/properties")
    assert r.status_code == 200, r.text
    body = r.json()
    assert "properties" in body
    for prop in body["properties"]:
        assert set(prop.keys()) >= {"id", "name", "timezone"}


async def test_finding_10_properties_endpoint_rejects_unauthenticated_access(asgi):
    r = await asgi.get("/api/v1/properties")
    assert r.status_code == 401
