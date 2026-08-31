"""Pins §13: logout was client-side only, so a captured token kept working for
the full 24 hours of its exp - through both the session layer (nothing ever
marked it revoked) and the in-process auth cache (auth.py's 30-minute
CACHE_DURATION would keep answering for it regardless).

Uses the in-process `asgi` client so login happens through *this worktree's*
login.py (the running docker-compose backend serves the main checkout, per
WORKTREE_SETUP.md). Mints fresh tokens per test rather than using the
session-scoped token_a/token_b fixtures, since these tests deliberately
revoke tokens and must not affect other tests in the same session.
"""

import pytest

from tests.conftest import CLIENT_A, CLIENT_B, LOGIN_PATH, LOGOUT_PATH, ME_PATH, OWNED

pytestmark = pytest.mark.integration

DASHBOARD_PATH = "/api/v1/dashboard/summary"


async def _login(asgi, creds: dict) -> str:
    r = await asgi.post(LOGIN_PATH, json=creds)
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _auth_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def test_finding_13a_token_rejected_on_me_after_logout(asgi):
    token = await _login(asgi, CLIENT_A)

    before = await asgi.get(ME_PATH, headers=_auth_headers(token))
    assert before.status_code == 200, before.text

    logout = await asgi.post(LOGOUT_PATH, headers=_auth_headers(token))
    assert logout.status_code == 200, logout.text

    after = await asgi.get(ME_PATH, headers=_auth_headers(token))
    assert after.status_code == 401, (
        f"expected 401 after logout, got {after.status_code}: {after.text}"
    )


async def test_finding_13b_token_rejected_on_a_protected_data_endpoint_after_logout(asgi):
    """Revocation must not be endpoint-specific - it has to be enforced in the
    shared authenticate_request dependency, not bolted onto /auth/me alone."""
    token = await _login(asgi, CLIENT_A)
    property_id = next(iter(OWNED["tenant-a"]))

    before = await asgi.get(
        DASHBOARD_PATH, params={"property_id": property_id}, headers=_auth_headers(token)
    )
    assert before.status_code == 200, before.text

    logout = await asgi.post(LOGOUT_PATH, headers=_auth_headers(token))
    assert logout.status_code == 200, logout.text

    after = await asgi.get(
        DASHBOARD_PATH, params={"property_id": property_id}, headers=_auth_headers(token)
    )
    assert after.status_code == 401, (
        f"expected 401 on dashboard/summary after logout, got {after.status_code}: {after.text}"
    )


async def test_finding_13c_logging_out_one_client_does_not_invalidate_the_other(asgi):
    token_a = await _login(asgi, CLIENT_A)
    token_b = await _login(asgi, CLIENT_B)

    logout_a = await asgi.post(LOGOUT_PATH, headers=_auth_headers(token_a))
    assert logout_a.status_code == 200, logout_a.text

    a_after = await asgi.get(ME_PATH, headers=_auth_headers(token_a))
    assert a_after.status_code == 401, a_after.text

    b_after = await asgi.get(ME_PATH, headers=_auth_headers(token_b))
    assert b_after.status_code == 200, (
        f"Client B's token must survive Client A's logout, got {b_after.status_code}: {b_after.text}"
    )
    assert b_after.json()["tenant_id"] == "tenant-b"


async def test_finding_13d_in_process_auth_cache_does_not_outlive_logout(asgi):
    """auth.py caches authentication per token for CACHE_DURATION (30 minutes).
    A fix that only marks the session revoked but forgets to also invalidate
    (or check ahead of) that cache would still serve this request from cache
    immediately after logout. Requesting /auth/me right before logging out
    guarantees the entry is populated and fresh (well within CACHE_DURATION)."""
    token = await _login(asgi, CLIENT_A)

    # Populate the auth cache for this token.
    warm = await asgi.get(ME_PATH, headers=_auth_headers(token))
    assert warm.status_code == 200, warm.text

    logout = await asgi.post(LOGOUT_PATH, headers=_auth_headers(token))
    assert logout.status_code == 200, logout.text

    # Immediately after logout - well inside CACHE_DURATION - a cache-only fix
    # would still answer 200 from the warmed entry.
    after = await asgi.get(ME_PATH, headers=_auth_headers(token))
    assert after.status_code == 401, (
        f"a cached authentication outlived logout: got {after.status_code}: {after.text}"
    )


async def test_finding_13e_logging_out_twice_is_idempotent(asgi):
    token = await _login(asgi, CLIENT_A)

    first = await asgi.post(LOGOUT_PATH, headers=_auth_headers(token))
    assert first.status_code == 200, first.text

    second = await asgi.post(LOGOUT_PATH, headers=_auth_headers(token))
    assert second.status_code == 200, (
        f"a repeat logout of an already-revoked token must not error, got "
        f"{second.status_code}: {second.text}"
    )


async def test_finding_13f_logout_without_a_token_is_a_safe_no_op(asgi):
    """Chosen behaviour: logout with no Authorization header is a safe no-op
    rather than a rejection. The caller's desired end state - "I hold no
    working token" - already holds, so there is nothing to fail on."""
    r = await asgi.post(LOGOUT_PATH)
    assert r.status_code == 200, r.text
