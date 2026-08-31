"""Proves the in-process ASGI client works, so backend lanes can test the code
in their own worktree rather than whatever is mounted into the container."""

import pytest

from tests.conftest import SEED

pytestmark = pytest.mark.integration


async def test_asgi_client_reaches_the_app_from_this_worktree(asgi):
    r = await asgi.get("/api/v1/health")
    assert r.status_code < 500


async def test_asgi_client_carries_authentication(asgi_a):
    r = await asgi_a.get("/api/v1/auth/me")
    assert r.status_code == 200, r.text
    assert r.json()["tenant_id"] == "tenant-a"


async def test_asgi_uses_the_stacks_postgres(asgi_a, db_conn):
    """The in-process app and the direct db_conn must see the same database."""
    expected = sum(v["count"] for v in SEED.values())
    n = await db_conn.fetchval("SELECT COUNT(*) FROM reservations")
    assert n == expected, f"seed changed: expected {expected} reservations, got {n}"
