import logging
from datetime import datetime
from decimal import Decimal
from typing import Any, Dict
from zoneinfo import ZoneInfo

from sqlalchemy import text

logger = logging.getLogger(__name__)


def month_bounds(tz: str, year: int, month: int) -> tuple[datetime, datetime]:
    """Local-midnight month boundaries for `tz`, converted to UTC.

    Returns a half-open range [start, end) suitable for
    ``check_in_date >= start AND check_in_date < end`` against a
    TIMESTAMP WITH TIME ZONE column.
    """
    zone = ZoneInfo(tz)

    start_local = datetime(year, month, 1, tzinfo=zone)
    if month < 12:
        end_local = datetime(year, month + 1, 1, tzinfo=zone)
    else:
        end_local = datetime(year + 1, 1, 1, tzinfo=zone)

    return start_local, end_local


async def _get_property_timezone(session, property_id: str, tenant_id: str) -> str:
    """Look up properties.timezone for the (property_id, tenant_id) pair."""
    query = text(
        """
        SELECT timezone
        FROM properties
        WHERE id = :property_id AND tenant_id = :tenant_id
        """
    )
    result = await session.execute(query, {"property_id": property_id, "tenant_id": tenant_id})
    row = result.fetchone()
    if row is None:
        raise ValueError(f"No property {property_id!r} for tenant {tenant_id!r}")
    return row.timezone


async def calculate_monthly_revenue(property_id: str, tenant_id: str, month: int, year: int) -> Decimal:
    """
    Calculates revenue for a specific month, using local-midnight boundaries
    in the property's own timezone (see month_bounds).
    """
    from app.core.database_pool import DatabasePool

    db_pool = DatabasePool()
    await db_pool.initialize()

    if not db_pool.session_factory:
        raise Exception("Database pool not available")

    async with db_pool.get_session() as session:
        tz = await _get_property_timezone(session, property_id, tenant_id)
        start_date, end_date = month_bounds(tz, year, month)

        logger.debug(
            "Querying monthly revenue for %s/%s from %s to %s", property_id, tenant_id, start_date, end_date
        )

        query = text(
            """
            SELECT SUM(total_amount) as total
            FROM reservations
            WHERE property_id = :property_id
            AND tenant_id = :tenant_id
            AND check_in_date >= :start_date
            AND check_in_date < :end_date
            """
        )

        result = await session.execute(
            query,
            {
                "property_id": property_id,
                "tenant_id": tenant_id,
                "start_date": start_date,
                "end_date": end_date,
            },
        )
        row = result.fetchone()

        if row is None or row.total is None:
            return Decimal("0")
        return Decimal(str(row.total))


async def calculate_total_revenue(property_id: str, tenant_id: str) -> Dict[str, Any]:
    """
    Aggregates revenue from the database. Raises on any failure - a failed
    computation must never be fabricated or returned as if it succeeded.
    """
    from app.core.database_pool import DatabasePool

    db_pool = DatabasePool()
    await db_pool.initialize()

    if not db_pool.session_factory:
        logger.error("Database pool not available for %s (tenant: %s)", property_id, tenant_id)
        raise Exception("Database pool not available")

    async with db_pool.get_session() as session:
        query = text(
            """
            SELECT
                property_id,
                SUM(total_amount) as total_revenue,
                COUNT(*) as reservation_count,
                COUNT(DISTINCT currency) as currency_count,
                MIN(currency) as currency
            FROM reservations
            WHERE property_id = :property_id AND tenant_id = :tenant_id
            GROUP BY property_id
            """
        )

        result = await session.execute(query, {"property_id": property_id, "tenant_id": tenant_id})
        row = result.fetchone()

        if row is None:
            return {
                "property_id": property_id,
                "tenant_id": tenant_id,
                "total": "0.000",
                "currency": "USD",
                "count": 0,
            }

        if row.currency_count > 1:
            raise ValueError(
                f"Cannot aggregate mixed currencies into one total for {property_id}/{tenant_id}"
            )

        total_revenue = Decimal(str(row.total_revenue))
        return {
            "property_id": property_id,
            "tenant_id": tenant_id,
            "total": str(total_revenue),
            "currency": row.currency,
            "count": row.reservation_count,
        }
