"""Pin §6: calculate_monthly_revenue must actually query the database, bind
tenant_id, and use the timezone-correct (§3) month boundaries.

The key fact: prop-001/tenant-a's res-tz-1 is 2024-02-29 23:30:00+00, which is
2024-03-01 00:30 in Europe/Paris - a March booking by local reckoning even
though it is still February in UTC.
"""

from decimal import Decimal

import pytest

from tests.conftest import TENANT_A, TENANT_B

pytestmark = pytest.mark.integration


async def test_finding_06_march_includes_the_timezone_shifted_reservation():
    from app.services.reservations import calculate_monthly_revenue

    total = await calculate_monthly_revenue("prop-001", TENANT_A, 3, 2024)
    assert total == Decimal("2250.000")


async def test_finding_06_february_excludes_the_timezone_shifted_reservation():
    """res-tz-1 must NOT be double counted into February, even though its
    check_in_date column value is still 2024-02-29 in UTC."""
    from app.services.reservations import calculate_monthly_revenue

    total = await calculate_monthly_revenue("prop-001", TENANT_A, 2, 2024)
    assert total == Decimal("0")


async def test_finding_06_tenant_id_is_bound_and_scopes_the_query():
    """tenant-b also owns a property_id of 'prop-001' (Mountain Lodge Beta) but
    has zero reservations against it - proves tenant_id actually filters the
    query rather than being ignored."""
    from app.services.reservations import calculate_monthly_revenue

    total = await calculate_monthly_revenue("prop-001", TENANT_B, 3, 2024)
    assert total == Decimal("0")


async def test_finding_06_monthly_revenue_for_a_tenant_b_property():
    from app.services.reservations import calculate_monthly_revenue

    total = await calculate_monthly_revenue("prop-004", TENANT_B, 3, 2024)
    assert total == Decimal("1776.500")
