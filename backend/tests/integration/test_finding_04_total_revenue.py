"""Pin the correct, real-database answer for §4/§5 combined: once the pool
points at the real database and the mock fallback is gone,
`calculate_total_revenue` must return the true seed totals.
"""

import pytest

from tests.conftest import SEED, TENANT_A

pytestmark = pytest.mark.integration


async def test_finding_04_total_revenue_matches_seed_for_prop_001_tenant_a():
    from app.services.reservations import calculate_total_revenue

    result = await calculate_total_revenue("prop-001", TENANT_A)

    expected = SEED[("prop-001", TENANT_A)]
    assert result["total"] == str(expected["total"])
    assert result["count"] == expected["count"]
    assert result["property_id"] == "prop-001"
    assert result["tenant_id"] == TENANT_A


@pytest.mark.parametrize("property_id,tenant_id", list(SEED.keys()))
async def test_finding_04_total_revenue_matches_seed_for_all_properties(property_id, tenant_id):
    from app.services.reservations import calculate_total_revenue

    result = await calculate_total_revenue(property_id, tenant_id)
    expected = SEED[(property_id, tenant_id)]

    assert result["total"] == str(expected["total"])
    assert result["count"] == expected["count"]
