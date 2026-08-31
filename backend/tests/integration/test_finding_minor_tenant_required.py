"""FINDINGS.md Minor issues table - dashboard.py:14.

`getattr(current_user, "tenant_id", "default_tenant") or "default_tenant"`
silently degraded to a shared tenant instead of failing closed. The fix
raises 403 whenever the authenticated user carries no tenant_id.

`TenantResolver.resolve_tenant_id` (owned by another lane) currently always
returns a concrete tenant for real logins, so this can't be triggered through
a normal login flow today - it is a defensive fix for a future regression.
These tests instead override the `authenticate_request` dependency directly,
which is the correct way to test *this* lane's endpoint logic in isolation
from the auth lanes' internals.
"""

import pytest

from app.core.auth import authenticate_request
from app.models.auth import AuthenticatedUser

pytestmark = pytest.mark.integration


def _no_tenant_user():
    return AuthenticatedUser(
        id="user-no-tenant",
        email="no-tenant@example.com",
        permissions=[],
        cities=[],
        is_admin=False,
        tenant_id=None,
    )


@pytest.fixture
def no_tenant_override(app):
    async def override():
        return _no_tenant_user()

    app.dependency_overrides[authenticate_request] = override
    try:
        yield
    finally:
        app.dependency_overrides.pop(authenticate_request, None)


async def test_finding_minor_dashboard_summary_403s_without_tenant_id(asgi, no_tenant_override):
    r = await asgi.get("/api/v1/dashboard/summary?property_id=prop-001")
    assert r.status_code == 403, r.text


async def test_finding_minor_properties_endpoint_403s_without_tenant_id(asgi, no_tenant_override):
    r = await asgi.get("/api/v1/properties")
    assert r.status_code == 403, r.text


async def test_finding_minor_missing_tenant_never_falls_back_to_default_tenant(asgi, no_tenant_override, redis_client):
    """The old behaviour masked a missing tenant_id as "default_tenant" and
    kept serving data. Confirm no such fallback tenant is ever used - no
    cache entry for it, and the response is a hard failure, not a 200."""
    r = await asgi.get("/api/v1/dashboard/summary?property_id=prop-001")
    assert r.status_code != 200

    keys = await redis_client.keys("*")
    assert not any("default_tenant" in k for k in keys), keys
