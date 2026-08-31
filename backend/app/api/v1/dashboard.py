from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, status

from app.core.auth import authenticate_request as get_current_user
from app.services.cache import get_revenue_summary

from .properties import get_property_for_tenant, require_tenant_id

router = APIRouter()


@router.get("/dashboard/summary")
async def get_dashboard_summary(
    property_id: str,
    current_user: Any = Depends(get_current_user),
) -> Dict[str, Any]:

    # Fail closed: an authenticated user without a tenant_id must never be
    # treated as a member of a shared "default_tenant" (FINDINGS.md minors).
    tenant_id = require_tenant_id(current_user)

    # FINDINGS.md §10: resolve ownership against (id, tenant_id) *before*
    # touching the cache or computing revenue. An unowned property_id must
    # never return 200, and must never populate the cache.
    owned_property = await get_property_for_tenant(property_id, tenant_id)
    if owned_property is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Property not found")

    revenue_data = await get_revenue_summary(property_id, tenant_id)

    # FINDINGS.md §2: money stays Decimal end to end. `calculate_total_revenue`
    # already returns `total` as a Decimal string; serialise it as a string,
    # never round-trip it through `float`.
    return {
        "property_id": revenue_data["property_id"],
        "total_revenue": str(revenue_data["total"]),
        "currency": revenue_data["currency"],
        "reservations_count": revenue_data["count"],
    }
