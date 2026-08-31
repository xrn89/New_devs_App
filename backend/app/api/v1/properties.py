"""Tenant-scoped property lookups.

FINDINGS.md §10 has two halves: a missing ownership check on
`/dashboard/summary` and a missing `/properties` endpoint (the frontend
hardcoded a property list because none existed). This module owns both the
new endpoint and the ownership-resolution helper `dashboard.py` uses.

This deliberately does not go through `app.core.database_pool.DatabasePool`
(owned by lane L1, and mid-fix there for FINDINGS.md §5): the ownership check
is a privacy control and must not depend on another lane's in-flight fix, so
it builds its own minimal async engine directly from `settings.database_url`.
"""

import asyncio
import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.config import settings
from app.core.auth import authenticate_request as get_current_user

logger = logging.getLogger(__name__)

router = APIRouter()


def _asyncpg_url(url: str) -> str:
    """Rewrite a plain postgres URL to use the asyncpg driver."""
    if url.startswith("postgresql+"):
        return url
    if url.startswith("postgresql://"):
        return "postgresql+asyncpg://" + url[len("postgresql://"):]
    if url.startswith("postgres://"):
        return "postgresql+asyncpg://" + url[len("postgres://"):]
    return url


# Like the Redis client in cache.py, the async engine's connections are bound
# to the event loop that created them. Recreate it whenever the running loop
# changes (e.g. between test functions under pytest-asyncio's default
# function-scoped loops) instead of holding one instance tied to whichever
# loop happened to be running at import time.
_engine: Optional[AsyncEngine] = None
_engine_loop: Optional[asyncio.AbstractEventLoop] = None


def _get_session_factory() -> async_sessionmaker:
    global _engine, _engine_loop
    loop = asyncio.get_running_loop()
    if _engine is None or _engine_loop is not loop:
        _engine = create_async_engine(_asyncpg_url(settings.database_url), pool_pre_ping=True)
        _engine_loop = loop
    return async_sessionmaker(bind=_engine, class_=AsyncSession, expire_on_commit=False)


def require_tenant_id(current_user: Any) -> str:
    """Fail closed when the authenticated user carries no tenant_id.

    The previous code (`getattr(current_user, "tenant_id", "default_tenant")
    or "default_tenant"`) silently degraded to a shared tenant, which would
    mask a future auth regression as a cross-tenant data merge. A missing
    tenant_id must be a hard 403, never a fallback identity.
    """
    tenant_id = getattr(current_user, "tenant_id", None)
    if not tenant_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No tenant associated with this account",
        )
    return tenant_id


async def get_property_for_tenant(property_id: str, tenant_id: str) -> Optional[Dict[str, Any]]:
    """Resolve a property scoped to (id, tenant_id). None if not owned."""
    session_factory = _get_session_factory()
    async with session_factory() as session:
        result = await session.execute(
            text(
                "SELECT id, tenant_id, name, timezone FROM properties "
                "WHERE id = :id AND tenant_id = :tenant_id"
            ),
            {"id": property_id, "tenant_id": tenant_id},
        )
        row = result.fetchone()
        if row is None:
            return None
        return {"id": row.id, "tenant_id": row.tenant_id, "name": row.name, "timezone": row.timezone}


async def list_properties_for_tenant(tenant_id: str) -> List[Dict[str, Any]]:
    """All properties owned by a tenant, for the tenant-scoped property list."""
    session_factory = _get_session_factory()
    async with session_factory() as session:
        result = await session.execute(
            text("SELECT id, name, timezone FROM properties WHERE tenant_id = :tenant_id ORDER BY id"),
            {"tenant_id": tenant_id},
        )
        return [{"id": row.id, "name": row.name, "timezone": row.timezone} for row in result.fetchall()]


@router.get("/properties")
async def get_properties(current_user: Any = Depends(get_current_user)) -> Dict[str, Any]:
    tenant_id = require_tenant_id(current_user)
    properties = await list_properties_for_tenant(tenant_id)
    return {"properties": properties}
