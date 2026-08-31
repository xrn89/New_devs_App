"""Pin §5: the pool must build its engine from `settings.database_url`, not
five `settings.supabase_db_*` attributes that do not exist on `Settings`.
"""

import inspect

import pytest

from app.core.database_pool import DatabasePool
from app.config import settings

pytestmark = pytest.mark.integration


def test_finding_05_source_does_not_reference_supabase_db_settings():
    """Static guard: no `supabase_db_*` attribute access anywhere in the pool
    module. This is what raised `AttributeError` on every initialisation."""
    source = inspect.getsource(DatabasePool.initialize)
    assert "supabase_db_" not in source


def test_finding_05_settings_object_has_no_supabase_db_attributes():
    """The attributes the old code read were never real - confirm they still
    are not, so a future edit can't silently reintroduce them."""
    for attr in ("supabase_db_user", "supabase_db_password", "supabase_db_host",
                 "supabase_db_port", "supabase_db_name"):
        assert not hasattr(settings, attr)


async def test_finding_05_pool_initializes_without_error_and_yields_a_session():
    pool = DatabasePool()
    await pool.initialize()

    assert pool.engine is not None
    assert pool.session_factory is not None

    async with pool.get_session() as session:
        from sqlalchemy import text
        result = await session.execute(text("SELECT 1"))
        assert result.scalar() == 1

    await pool.close()
