"""Harness smoke test. Proves pytest, asyncio mode and imports work.

Not a regression test - delete nothing here, but do not add findings coverage
here either. Findings get their own files, one per finding.
"""

import pytest

from tests.conftest import FORBIDDEN_MOCK_TOTALS, OWNED, SEED, TENANT_A, TENANT_B


def test_harness_collects():
    assert True


async def test_harness_runs_async_without_a_decorator():
    """asyncio_mode = "auto" must be on, or every async test silently skips."""
    assert True


def test_seed_constants_are_self_consistent():
    for tenant, props in OWNED.items():
        for prop in props:
            assert (prop, tenant) in SEED, f"{prop}/{tenant} owned but has no expected total"


def test_mock_totals_are_distinguishable_from_real_ones():
    """The §4 mock table must never be mistaken for a correct answer.

    Each mock value differs from the real seed total for the same property, so
    an assertion on the real number cannot accidentally pass on mock data.
    """
    real = {str(v["total"]) for v in SEED.values()}
    assert real.isdisjoint(FORBIDDEN_MOCK_TOTALS)
