from fastapi import APIRouter, HTTPException, status, Depends
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, EmailStr
from typing import Optional, Dict, Any
from ...database import supabase
from ...core.tenant_resolver import TenantResolver
from ...core.auth import security, invalidate_user_cache, revoke_token
from ...models.auth import Permission
import logging
import hashlib
import secrets
from datetime import datetime, timedelta
import jwt
from ...config import settings

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)

# §13: the token used to be valid for 24 hours with no way to revoke it early.
# Logout now revokes tokens server-side (see revoke_token / is_token_revoked in
# core/auth.py), which removes the need for a short-lived access token to
# limit the blast radius of a *leaked* (as opposed to logged-out) token on its
# own. Still, 24 hours is long for a bearer token that is only ever presented
# directly (there is no key rotation, no audience restriction beyond this
# app). 15 minutes keeps a leaked-but-never-logged-out token's exposure window
# small, and a refresh token (7 days, opaque, exchanged at /auth/refresh)
# keeps the session itself long-lived without requiring the access token
# alone to carry that long a trust window.
ACCESS_TOKEN_LIFETIME = timedelta(minutes=15)
REFRESH_TOKEN_LIFETIME = timedelta(days=7)

# In-memory refresh token store: opaque token -> user_data used to mint a new
# access token. This is intentionally simple (no new persistent storage, no
# shared seed tables touched) - refresh tokens are a convenience for renewing
# a session without re-entering credentials, not the security boundary; the
# access token's short lifetime plus server-side revocation are.
_refresh_tokens: Dict[str, Dict[str, Any]] = {}


class LoginRequest(BaseModel):
    email: EmailStr
    password: str

class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    refresh_token: str
    expires_in: int
    user: Dict[str, Any]
    error: Optional[str] = None


class RefreshRequest(BaseModel):
    refresh_token: str


def _issue_tokens(user_data: Dict[str, Any]) -> Dict[str, Any]:
    """Mint an access token (short-lived JWT) and a refresh token (opaque,
    longer-lived) for the given JWT payload base."""
    payload = dict(user_data)
    payload["exp"] = datetime.utcnow() + ACCESS_TOKEN_LIFETIME
    access_token = jwt.encode(payload, settings.secret_key, algorithm="HS256")

    refresh_token = secrets.token_urlsafe(32)
    _refresh_tokens[refresh_token] = {
        "user_data": user_data,
        "expires_at": datetime.utcnow() + REFRESH_TOKEN_LIFETIME,
    }

    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expires_in": int(ACCESS_TOKEN_LIFETIME.total_seconds()),
    }

ADMIN_EMAILS = [
    "sid@theflexliving.com",
    "raouf@theflexliving.com", 
    "michael@theflexliving.com",
    "candidate@propertyflow.com"
]

@router.post("/login", response_model=LoginResponse)
async def login(request: LoginRequest):
    """Login endpoint for local authentication"""
    try:
        email = request.email.lower().strip()
        password = request.password.strip()
        
        logger.info(f"[LOGIN] Attempting login for: {email}")
        
        # Static credentials - Tenant A.
        if email == "sunset@propertyflow.com" and password == "client_a_2024":
            logger.info("[LOGIN] Challenge Mode: Tenant A (Sunset Properties)")
            
            # Create mock JWT token
            user_data = {
                "id": "user-sunset",
                "email": "sunset@propertyflow.com",
                "app_metadata": {"role": "user", "tenant_id": "tenant-a"},
                "user_metadata": {"name": "Sunset Properties Manager"},
                "aud": "authenticated",
                "created_at": datetime.utcnow().isoformat(),
            }

            tokens = _issue_tokens(user_data)

            return LoginResponse(
                access_token=tokens["access_token"],
                refresh_token=tokens["refresh_token"],
                expires_in=tokens["expires_in"],
                user={
                    "id": "user-sunset",
                    "email": "sunset@propertyflow.com",
                    "name": "Sunset Properties Manager",
                    "is_admin": False,
                    "tenant_id": "tenant-a",
                    "permissions": [],
                    "cities": []
                }
            )
            
        # Static credentials - Tenant B.
        if email == "ocean@propertyflow.com" and password == "client_b_2024":
            logger.info("[LOGIN] Challenge Mode: Tenant B (Ocean Rentals)")
            
            # Create mock JWT token
            user_data = {
                "id": "user-ocean",
                "email": "ocean@propertyflow.com",
                "app_metadata": {"role": "user", "tenant_id": "tenant-b"},
                "user_metadata": {"name": "Ocean Rentals Manager"},
                "aud": "authenticated",
                "created_at": datetime.utcnow().isoformat(),
            }

            tokens = _issue_tokens(user_data)

            return LoginResponse(
                access_token=tokens["access_token"],
                refresh_token=tokens["refresh_token"],
                expires_in=tokens["expires_in"],
                user={
                    "id": "user-ocean",
                    "email": "ocean@propertyflow.com",
                    "name": "Ocean Rentals Manager",
                    "is_admin": False,
                    "tenant_id": "tenant-b",
                    "permissions": [],
                    "cities": []
                }
            )
        
        # For other users, check if they exist in the database
        # This is a simplified auth - in production you'd check password hashes
        try:
            # Check if user exists in Supabase auth
            user_result = supabase.auth.admin.list_users()
            users = user_result if hasattr(user_result, '__iter__') else []
            
            user = None
            for u in users:
                if u.email and u.email.lower() == email:
                    user = u
                    break
                    
            if not user:
                logger.warning(f"[LOGIN] User not found: {email}")
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Invalid credentials"
                )
            
            # Get user permissions
            permissions_response = (
                supabase.service.table("user_permissions")
                .select("section, action")
                .eq("user_id", user.id)
                .execute()
            )
            permissions = [Permission(**perm) for perm in permissions_response.data]
            
            # Get user cities  
            cities_response = (
                supabase.service.table("users_city")
                .select("city_name")
                .eq("user_id", user.id)
                .execute()
            )
            user_cities = [city["city_name"].lower() for city in cities_response.data if city.get("city_name")]
            
            # Check admin status
            is_admin = (
                user.email in ADMIN_EMAILS or 
                (user.app_metadata and user.app_metadata.get("role") == "admin")
            )
            
            # Resolve tenant ID
            tenant_id = await TenantResolver.resolve_tenant_id(user_id=user.id, user_email=user.email)
            
            # Create JWT token
            user_data = {
                "id": user.id,
                "email": user.email,
                "is_admin": is_admin,
                "tenant_id": tenant_id,
                "aud": "authenticated"
            }

            tokens = _issue_tokens(user_data)

            logger.info(f"[LOGIN] Success for {email}")

            return LoginResponse(
                access_token=tokens["access_token"],
                refresh_token=tokens["refresh_token"],
                expires_in=tokens["expires_in"],
                user={
                    "id": user.id,
                    "email": user.email,
                    "name": user.user_metadata.get("name", email.split("@")[0]) if user.user_metadata else email.split("@")[0],
                    "is_admin": is_admin,
                    "tenant_id": tenant_id,
                    "permissions": [{"section": p.section, "action": p.action} for p in permissions],
                    "cities": user_cities
                }
            )
            
        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"[LOGIN] Database error for {email}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Login failed"
            )
            
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[LOGIN] Unexpected error: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Login failed"
        )


@router.post("/refresh")
async def refresh(request: RefreshRequest):
    """Exchange a refresh token for a new (short-lived) access token."""
    entry = _refresh_tokens.get(request.refresh_token)
    if not entry or entry["expires_at"] < datetime.utcnow():
        _refresh_tokens.pop(request.refresh_token, None)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        )

    tokens = _issue_tokens(entry["user_data"])
    return {
        "access_token": tokens["access_token"],
        "token_type": "bearer",
        "expires_in": tokens["expires_in"],
    }


@router.post("/logout")
async def logout(credentials: Optional[HTTPAuthorizationCredentials] = Depends(security)):
    """Logout endpoint.

    Revokes the caller's current access token server-side (§13) so it cannot
    be replayed after logout: the token hash is added to the revocation
    denylist checked by every subsequent authenticate_request call, and any
    matching in-process auth cache entry is dropped immediately so a cached
    authentication cannot outlive the logout for up to CACHE_DURATION.

    Chosen behaviour for a missing or already-invalid token: safe no-op. The
    caller's desired end state - "I hold no working token" - already holds in
    that case, so logout still returns success rather than surfacing a 401
    for something that isn't the caller's problem to fix.
    """
    token = getattr(credentials, "credentials", None)
    if token:
        try:
            payload = jwt.decode(
                token,
                settings.secret_key,
                algorithms=["HS256"],
                audience="authenticated",
                options={"verify_exp": False},
            )
            await revoke_token(token, payload.get("exp"))
            user_id = payload.get("id")
            if user_id:
                invalidate_user_cache(user_id)
        except Exception as e:
            # Malformed / already-revoked / foreign token: nothing to revoke,
            # but that is not a reason to fail the logout request.
            logger.info(f"[LOGOUT] Token could not be decoded, nothing to revoke: {e}")

    return {"message": "Logged out successfully"}
