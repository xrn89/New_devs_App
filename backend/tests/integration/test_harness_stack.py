"""Harness smoke test against the live stack, plus verification of the ground
truth in conftest.SEED.

If this file fails, every other integration test is untrustworthy: either the
stack is misconfigured or the numbers the suite asserts against are wrong.
"""

from decimal import Decimal

import pytest

from tests.conftest import OWNED, SEED

pytestmark = pytest.mark.integration


def test_login_works_for_both_clients(token_a, token_b):
    assert token_a and token_b
    assert token_a != token_b


async def test_seed_totals_match_the_database(db_conn):
    """conftest.SEED is hand-computed from seed.sql - confirm against Postgres."""
    rows = await db_conn.fetch(
        """
        SELECT property_id, tenant_id, COUNT(*) AS n, COALESCE(SUM(total_amount), 0) AS total
        FROM reservations GROUP BY property_id, tenant_id
        """
    )
    actual = {(r["property_id"], r["tenant_id"]): (int(r["n"]), Decimal(str(r["total"]))) for r in rows}

    for key, expected in SEED.items():
        n, total = actual.get(key, (0, Decimal("0")))
        assert n == expected["count"], f"{key}: reservation count"
        assert total == expected["total"], f"{key}: total"


async def test_seed_ownership_matches_the_database(db_conn):
    rows = await db_conn.fetch("SELECT id, tenant_id FROM properties")
    actual = {}
    for r in rows:
        actual.setdefault(r["tenant_id"], set()).add(r["id"])
    assert actual == OWNED


async def test_march_boundary_row_is_february_in_utc_and_march_in_paris(db_conn):
    """The row that makes §3 real. If this ever stops being true, §3's tests are
    testing nothing."""
    row = await db_conn.fetchrow(
        "SELECT check_in_date, total_amount FROM reservations WHERE id = 'res-tz-1'"
    )
    assert row is not None, "res-tz-1 missing from seed - §3 is untestable"
    assert Decimal(str(row["total_amount"])) == Decimal("1250.000")

    utc = row["check_in_date"]
    assert (utc.year, utc.month, utc.day) == (2024, 2, 29), "expected the UTC-side February date"

    from zoneinfo import ZoneInfo

    paris = utc.astimezone(ZoneInfo("Europe/Paris"))
    assert (paris.year, paris.month, paris.day) == (2024, 3, 1), "expected March 1 in Europe/Paris"


async def test_redis_fixture_starts_empty(redis_client):
    assert await redis_client.keys("*") == []
