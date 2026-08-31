"""FINDINGS.md §2 - Decimal money passed through float.

`dashboard.py` used to do `float(revenue_data['total'])`. Amounts are stored
`NUMERIC(10, 3)` and the seed data exercises exactly the lossy case
(333.333 + 333.333 + 333.334 = 1000.000, exact only in Decimal). The fix keeps
money as `Decimal` end to end and serialises it as a string.

Most of these tests patch `calculate_total_revenue` (via monkeypatching the
name imported into `app.services.cache`) so they pin dashboard.py's
serialisation behaviour on its own, independent of L1's database pool / mock
fallback fix. The one test that checks the *real* seed value end to end can
only go green once L1 lands (§5 pool config, §4 mock removal) and is marked
xfail until then.
"""

import json
from decimal import Decimal

import pytest

pytestmark = pytest.mark.integration

PROP = "prop-001"


def _patch_revenue(monkeypatch, total: str, count: int, tenant_id: str = "tenant-a", currency: str = "USD"):
    async def fake_calculate_total_revenue(property_id: str, tenant_id_: str):
        return {
            "property_id": property_id,
            "tenant_id": tenant_id_,
            "total": total,
            "currency": currency,
            "count": count,
        }

    monkeypatch.setattr(
        "app.services.reservations.calculate_total_revenue",
        fake_calculate_total_revenue,
    )


async def test_finding_02_total_revenue_is_a_json_string_not_a_float(asgi_a, redis_client, monkeypatch):
    _patch_revenue(monkeypatch, total="1000.000", count=3)

    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r.status_code == 200, r.text

    # Inspect the raw wire bytes, not the parsed .json() convenience, so a
    # JSON number (1000.0) can't be confused with a JSON string ("1000.000").
    parsed = json.loads(r.content)
    assert isinstance(parsed["total_revenue"], str), type(parsed["total_revenue"])
    assert parsed["total_revenue"] == "1000.000"


async def test_finding_02_three_decimal_precision_survives_without_drift(asgi_a, redis_client, monkeypatch):
    """333.333 + 333.333 + 333.334 must serialise as exactly '1000.000' -
    the classic case where a float round-trip introduces drift."""
    exact_total = str(Decimal("333.333") + Decimal("333.333") + Decimal("333.334"))
    assert exact_total == "1000.000"  # sanity: exact in Decimal

    _patch_revenue(monkeypatch, total=exact_total, count=3)

    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r.status_code == 200, r.text
    parsed = json.loads(r.content)
    assert parsed["total_revenue"] == "1000.000"

    # float() would have been lossless for this particular sum by luck, so
    # additionally check a subtler value that float repr would mangle. Use a
    # different property so the first call's cache entry can't mask this.
    _patch_revenue(monkeypatch, total="0.100", count=1)
    r2 = await asgi_a.get("/api/v1/dashboard/summary?property_id=prop-002")
    parsed2 = json.loads(r2.content)
    assert parsed2["total_revenue"] == "0.100"
    assert parsed2["total_revenue"] != str(float("0.100"))  # "0.1", not "0.100"


async def test_finding_02_json_loads_never_yields_a_float_on_the_money_field(asgi_a, redis_client, monkeypatch):
    _patch_revenue(monkeypatch, total="4975.500", count=4)

    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r.status_code == 200, r.text

    body = json.loads(r.content)
    assert not isinstance(body["total_revenue"], float)
    assert isinstance(body["total_revenue"], str)


@pytest.mark.xfail(
    reason="depends on L1 landing §5 (database pool config) and §4 (mock fallback removal) "
    "so calculate_total_revenue actually reads the seeded database instead of returning "
    "the hardcoded mock total for prop-001.",
    strict=False,
)
async def test_finding_02_prop001_tenant_a_total_matches_seed_exactly(asgi_a, redis_client):
    from tests.conftest import SEED, TENANT_A

    r = await asgi_a.get(f"/api/v1/dashboard/summary?property_id={PROP}")
    assert r.status_code == 200, r.text
    body = json.loads(r.content)

    expected = SEED[(PROP, TENANT_A)]
    assert body["total_revenue"] == str(expected["total"])
    assert body["reservations_count"] == expected["count"]
