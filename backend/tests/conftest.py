"""Shared fixtures for the backend test suite.

Two tiers:

* ``tests/unit``        - pure logic, no I/O. Always runs.
* ``tests/integration`` - drives the live ``docker-compose`` stack over its host
  ports. Auto-skipped when the stack is not up, so the suite stays green on a
  laptop with nothing running and in CI.

Every test in this suite exists to pin one defect from FINDINGS.md. Name tests
``test_finding_<n>_<what>`` so the mapping survives.
"""

import os
from decimal import Decimal

import httpx
import pytest

# --- Host-side endpoints of the docker-compose stack -------------------------
# Ports come from docker-compose.yml; db and redis are remapped to avoid
# colliding with anything already running locally.
API_BASE = os.getenv("TEST_API_BASE", "http://localhost:8000")
# The nginx container that serves the built frontend bundle and, since the §11
# fix, proxies /api/ to the backend. Tests that go through this URL exercise the
# *deployed* artifact - the built bundle and the nginx config - which the
# in-process ASGI fixtures deliberately do not.
WEB_BASE = os.getenv("TEST_WEB_BASE", "http://localhost:3000")
DB_DSN = os.getenv("TEST_DB_DSN", "postgresql://postgres:postgres@localhost:5433/propertyflow")
REDIS_URL = os.getenv("TEST_REDIS_URL", "redis://localhost:6380/0")

# --- Credentials from ASSIGNMENT.md ------------------------------------------
CLIENT_A = {"email": "sunset@propertyflow.com", "password": "client_a_2024"}
CLIENT_B = {"email": "ocean@propertyflow.com", "password": "client_b_2024"}

TENANT_A = "tenant-a"
TENANT_B = "tenant-b"

# --- Ground truth derived from database/seed.sql -----------------------------
# These are the numbers the fixes must produce. They are computed from the seed
# by hand so a test failure means the code is wrong, not the fixture.
#
# prop-001 / tenant-a:
#   res-tz-1  2024-02-29 23:30+00 = 2024-03-01 00:30 Europe/Paris -> MARCH   1250.000
#   res-dec-1 2024-03-15                                                       333.333
#   res-dec-2 2024-03-16                                                       333.333
#   res-dec-3 2024-03-17                                                       333.334
SEED = {
    # (property_id, tenant_id): {"total": all-time, "count": n, "march": tz-correct March}
    ("prop-001", TENANT_A): {"total": Decimal("2250.000"), "count": 4, "march": Decimal("2250.000")},
    ("prop-002", TENANT_A): {"total": Decimal("4975.500"), "count": 4, "march": Decimal("4975.500")},
    ("prop-003", TENANT_A): {"total": Decimal("6100.500"), "count": 2, "march": Decimal("6100.500")},
    ("prop-004", TENANT_B): {"total": Decimal("1776.500"), "count": 4, "march": Decimal("1776.500")},
    ("prop-005", TENANT_B): {"total": Decimal("3256.000"), "count": 3, "march": Decimal("3256.000")},
    # tenant-b owns prop-001 too (Mountain Lodge Beta) but has zero reservations on it.
    ("prop-001", TENANT_B): {"total": Decimal("0.000"), "count": 0, "march": Decimal("0.000")},
}

# Properties each tenant actually owns, per database/seed.sql.
OWNED = {
    TENANT_A: {"prop-001", "prop-002", "prop-003"},
    TENANT_B: {"prop-001", "prop-004", "prop-005"},
}

# The pre-fix mock table from reservations.py. No test may ever observe these.
FORBIDDEN_MOCK_TOTALS = {"1000.00", "4975.50", "6100.50", "1776.50", "3256.00"}


def pytest_configure(config):
    config.addinivalue_line("markers", "integration: requires the docker-compose stack to be up")
    config.addinivalue_line(
        "markers",
        "e2e: drives the deployed containers over their published ports (nginx + backend), "
        "so it fails if the image is stale - rebuild with `docker compose up -d --build`",
    )


def _stack_is_up() -> bool:
    try:
        r = httpx.get(f"{API_BASE}/api/v1/health", timeout=2.0)
        return r.status_code < 500
    except Exception:
        return False


@pytest.fixture(scope="session")
def stack():
    """Skip the test unless the docker-compose stack answers."""
    if not _stack_is_up():
        pytest.skip(f"stack not reachable at {API_BASE} - run `docker compose up -d`")
    return API_BASE


@pytest.fixture(scope="session")
def api_base(stack):
    return stack


# login.py mounts its router with prefix="/auth" under the /api/v1 include.
LOGIN_PATH = "/api/v1/auth/login"
LOGOUT_PATH = "/api/v1/auth/logout"
ME_PATH = "/api/v1/auth/me"


def _login(base: str, creds: dict) -> str:
    r = httpx.post(f"{base}{LOGIN_PATH}", json=creds, timeout=10.0)
    r.raise_for_status()
    return r.json()["access_token"]


@pytest.fixture(scope="session")
def token_a(api_base) -> str:
    return _login(api_base, CLIENT_A)


@pytest.fixture(scope="session")
def token_b(api_base) -> str:
    return _login(api_base, CLIENT_B)


@pytest.fixture
def client_a(api_base, token_a):
    with httpx.Client(base_url=api_base, headers={"Authorization": f"Bearer {token_a}"}, timeout=10.0) as c:
        yield c


@pytest.fixture
def client_b(api_base, token_b):
    with httpx.Client(base_url=api_base, headers={"Authorization": f"Bearer {token_b}"}, timeout=10.0) as c:
        yield c


@pytest.fixture
def anon(api_base):
    with httpx.Client(base_url=api_base, timeout=10.0) as c:
        yield c


@pytest.fixture
async def redis_client(stack):
    """Async Redis client against the stack, flushed before each test.

    Flushing is what makes cache-key assertions deterministic: a test that
    inspects KEYS must not see leftovers from the previous one.
    """
    import redis.asyncio as redis

    client = redis.Redis.from_url(REDIS_URL, decode_responses=True)
    await client.flushdb()
    try:
        yield client
    finally:
        await client.aclose()


@pytest.fixture
async def db_conn(stack):
    """Direct asyncpg connection to the seeded database, for ground-truth checks."""
    import asyncpg

    conn = await asyncpg.connect(DB_DSN)
    try:
        yield conn
    finally:
        await conn.close()


# --- In-process app under test -----------------------------------------------
# The docker-compose backend mounts ./backend from the MAIN checkout, so a
# container can never see a worktree's code. Backend lanes therefore exercise
# their own source in-process over ASGI, while still using the stack's real
# Postgres and Redis on their host ports. Application code comes from the
# worktree; only the data stores are shared.
#
# The env vars must be set before app.config.Settings is constructed, hence the
# assignment at import time rather than inside a fixture.
os.environ.setdefault("DATABASE_URL", DB_DSN)
os.environ.setdefault("REDIS_URL", REDIS_URL)
os.environ.setdefault("SECRET_KEY", "debug_challenge_secret")


@pytest.fixture(scope="session")
def app(stack):
    """The FastAPI app from *this worktree*, not from the running container."""
    from app.main import app as fastapi_app

    return fastapi_app


@pytest.fixture
async def asgi(app):
    """Unauthenticated in-process client."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver", timeout=30.0) as c:
        yield c


@pytest.fixture
async def asgi_a(app, token_a):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver",
        headers={"Authorization": f"Bearer {token_a}"}, timeout=30.0,
    ) as c:
        yield c


@pytest.fixture
async def asgi_b(app, token_b):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver",
        headers={"Authorization": f"Bearer {token_b}"}, timeout=30.0,
    ) as c:
        yield c


def _web_is_up() -> bool:
    try:
        return httpx.get(WEB_BASE, timeout=2.0).status_code < 500
    except Exception:
        return False


@pytest.fixture(scope="session")
def web():
    """Skip unless the nginx container serving the frontend answers.

    Note what this fixture does NOT give you: freshness. nginx serves a bundle
    baked at image build time, so a green e2e run only proves the *last built*
    image is correct. Rebuild before trusting it.
    """
    if not _web_is_up():
        pytest.skip(f"frontend container not reachable at {WEB_BASE}")
    return WEB_BASE


def login_via_web(web_base: str, creds: dict) -> str:
    """Authenticate through nginx rather than straight to the backend."""
    r = httpx.post(f"{web_base}{LOGIN_PATH}", json=creds, timeout=10.0)
    r.raise_for_status()
    return r.json()["access_token"]
