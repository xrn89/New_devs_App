"""Pin §4: a database failure must raise, never be papered over with the
hardcoded per-property mock table. No code path may return a value in
FORBIDDEN_MOCK_TOTALS.
"""

import pytest

from tests.conftest import FORBIDDEN_MOCK_TOTALS, TENANT_A

pytestmark = pytest.mark.integration


async def test_finding_04_database_failure_raises_instead_of_returning_mock_data(monkeypatch):
    """Simulate a database outage by monkeypatching the pool's initialize to
    leave it uninitialised (mirrors what happened for real under §5), and
    confirm the failure propagates instead of returning a fabricated total.
    """
    from app.core.database_pool import DatabasePool
    from app.services import reservations

    async def broken_initialize(self):
        # Simulates the exact failure mode from §5: pool never comes up.
        self.engine = None
        self.session_factory = None

    monkeypatch.setattr(DatabasePool, "initialize", broken_initialize)

    with pytest.raises(Exception):
        await reservations.calculate_total_revenue("prop-001", TENANT_A)


async def test_finding_04_no_mock_fallback_branch_exists_in_source():
    """Static guard: the mock table itself must be gone from the module."""
    import inspect

    from app.services import reservations

    source = inspect.getsource(reservations)
    for forbidden_total in FORBIDDEN_MOCK_TOTALS:
        assert forbidden_total not in source, f"mock total {forbidden_total} still present in reservations.py"


async def test_finding_04_real_call_never_returns_a_forbidden_mock_total():
    from app.services import reservations

    result = await reservations.calculate_total_revenue("prop-001", TENANT_A)
    assert result["total"] not in FORBIDDEN_MOCK_TOTALS
