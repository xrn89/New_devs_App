"""Pins §13's second defect: a 24-hour access token that could not previously
be revoked at all. The fix pairs a short-lived access token with server-side
revocation (see tests/integration/test_finding_13_logout_invalidates_token.py)
and a longer-lived refresh token so the *session* can still be long-lived
without the *access token* alone carrying that much trust.

Pure unit test - no stack, no I/O. Exercises app.api.v1.login._issue_tokens
directly rather than going through the /auth/login endpoint, since the login
endpoint's non-static-credential branch talks to Supabase.
"""

from datetime import datetime, timedelta

import jwt
import pytest

from app.api.v1.login import ACCESS_TOKEN_LIFETIME, REFRESH_TOKEN_LIFETIME, _issue_tokens
from app.config import settings

OLD_LIFETIME = timedelta(hours=24)


def _decode(token: str) -> dict:
    return jwt.decode(
        token,
        settings.secret_key,
        algorithms=["HS256"],
        audience="authenticated",
    )


def test_finding_13_access_token_lifetime_is_not_24_hours():
    """The pre-fix lifetime (login.py:54 before the fix) was exactly 24 hours.
    A token that could not be revoked at all must not still be handed out
    with a full day of validity."""
    assert ACCESS_TOKEN_LIFETIME < OLD_LIFETIME
    assert ACCESS_TOKEN_LIFETIME <= timedelta(hours=1), (
        "chosen lifetime is not meaningfully shorter than the old 24h token"
    )


def test_finding_13_issued_token_exp_matches_the_chosen_lifetime():
    tokens = _issue_tokens({
        "id": "user-test",
        "email": "test@example.com",
        "aud": "authenticated",
    })

    payload = _decode(tokens["access_token"])
    exp = datetime.utcfromtimestamp(payload["exp"])
    now = datetime.utcnow()

    lifetime = exp - now
    # Allow a few seconds of slack for test execution time.
    assert lifetime <= ACCESS_TOKEN_LIFETIME + timedelta(seconds=5)
    assert lifetime > timedelta(0)
    assert lifetime < OLD_LIFETIME


def test_finding_13_expires_in_reported_to_the_client_matches_the_token():
    tokens = _issue_tokens({
        "id": "user-test",
        "email": "test@example.com",
        "aud": "authenticated",
    })
    assert tokens["expires_in"] == int(ACCESS_TOKEN_LIFETIME.total_seconds())


def test_finding_13_refresh_token_is_issued_and_is_longer_lived_than_the_access_token():
    tokens = _issue_tokens({
        "id": "user-test",
        "email": "test@example.com",
        "aud": "authenticated",
    })
    assert tokens["refresh_token"]
    assert tokens["refresh_token"] != tokens["access_token"]
    assert REFRESH_TOKEN_LIFETIME > ACCESS_TOKEN_LIFETIME
