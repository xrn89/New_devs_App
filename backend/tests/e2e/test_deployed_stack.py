"""End-to-end tests against the *deployed* containers.

Why this file exists
--------------------
Every other test in this repository exercises code in isolation: the backend
suites build the FastAPI app in-process over an ASGI transport, and the frontend
suites run in jsdom with `fetch` mocked. Neither touches what a browser actually
receives.

That left a real gap. FINDINGS.md §11 was not a code bug at all - the source was
fine and its unit tests passed. It was the *build and serving* layer: Vite
inlined an undefined value because `.dockerignore` hid `.env` from the build,
and nginx's SPA fallback then answered `/api/*` with `index.html` and a `200`,
so a failed API call looked successful until `JSON.parse` choked on HTML. No
in-process test can see any of that.

These tests go through the published ports - nginx on :3000 and the backend on
:8000 - so they fail if the deployed image is wrong, even when every unit test
is green.

They are marked `e2e` and skip when the stack is down. A green run proves the
*last built* image is correct; rebuild before trusting it.
"""

import json

import httpx
import pytest

from tests.conftest import (
    CLIENT_A,
    CLIENT_B,
    LOGOUT_PATH,
    ME_PATH,
    OWNED,
    SEED,
    TENANT_A,
    TENANT_B,
    login_via_web,
)

pytestmark = [pytest.mark.integration, pytest.mark.e2e]


# --- nginx routing (§11 and the SPA-fallback minor) --------------------------
# Pre-fix, every one of these returned `200 text/html`, because try_files
# answered unmatched /api/* with index.html.


def test_e2e_api_route_through_nginx_returns_json_not_the_spa_shell(web):
    r = httpx.get(f"{web}/api/v1/health", timeout=10.0)
    assert r.headers["content-type"].startswith("application/json"), r.headers
    assert "<!DOCTYPE" not in r.text


def test_e2e_unknown_api_route_404s_instead_of_returning_html_200(web):
    r = httpx.get(f"{web}/api/v1/definitely-not-a-route", timeout=10.0)
    assert r.status_code == 404, f"got {r.status_code}; SPA fallback is swallowing API 404s"
    assert r.headers["content-type"].startswith("application/json")


def test_e2e_spa_route_still_serves_the_app_shell(web):
    """The fix must not break client-side routing: /login is not a file."""
    r = httpx.get(f"{web}/login", timeout=10.0)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/html")


def test_e2e_profile_endpoint_is_reachable_as_json_through_the_frontend_origin(web):
    """The exact §11 symptom: this returned 200 text/html, so response.ok was
    true and the failure only surfaced later as `Unexpected token '<'`."""
    r = httpx.get(f"{web}/api/v1/profile", timeout=10.0)
    assert r.headers["content-type"].startswith("application/json")
    assert r.status_code == 401, "unauthenticated profile should be rejected, not served HTML"

    token = login_via_web(web, CLIENT_A)
    r = httpx.get(f"{web}/api/v1/profile", headers={"Authorization": f"Bearer {token}"}, timeout=10.0)
    assert r.status_code == 200, r.text
    assert "profile" in r.json()


# --- the built bundle (§11 build-arg half) -----------------------------------


def test_e2e_built_bundle_does_not_ship_an_empty_api_base(web):
    """`VITE_BACKEND_URL` must be inlined at build time.

    Pre-fix, `.dockerignore` hid `.env` from the build context, Vite inlined
    `undefined`, and `getApiBase()` returned '' - so every caller issued a
    relative URL. A runtime `environment:` entry cannot fix this, which is
    exactly why it needs asserting against the served asset.
    """
    index = httpx.get(f"{web}/", timeout=10.0).text
    assets = [s for s in index.split('"') if s.startswith("/assets/") and s.endswith(".js")]
    assert assets, f"no JS asset found in served index.html: {index[:300]}"

    bundle = httpx.get(f"{web}{assets[0]}", timeout=30.0).text
    assert "localhost:8000" in bundle, "the API base URL was not inlined into the built bundle"


# --- tenant isolation through the real container (§10, §1, §2) ---------------


@pytest.mark.parametrize("creds,tenant", [(CLIENT_A, TENANT_A), (CLIENT_B, TENANT_B)])
def test_e2e_every_owned_property_is_readable_and_every_other_one_404s(web, creds, tenant):
    """The full ownership matrix, against the deployed backend.

    Signed in as Client B pre-fix, prop-002 and prop-003 - which exist only for
    tenant-a - returned 200 OK with tenant-a's real revenue.
    """
    token = login_via_web(web, creds)
    headers = {"Authorization": f"Bearer {token}"}
    all_props = sorted(OWNED[TENANT_A] | OWNED[TENANT_B])

    for prop in all_props:
        r = httpx.get(
            f"{web}/api/v1/dashboard/summary", params={"property_id": prop}, headers=headers, timeout=10.0
        )
        if prop in OWNED[tenant]:
            assert r.status_code == 200, f"{tenant} owns {prop} but got {r.status_code}"
            expected = SEED[(prop, tenant)]
            assert r.json()["reservations_count"] == expected["count"], f"{prop}/{tenant}"
        else:
            assert r.status_code == 404, (
                f"{tenant} does NOT own {prop} but got {r.status_code} - cross-tenant read"
            )


def test_e2e_money_crosses_the_wire_as_a_string_not_a_float(web):
    """§2: a JSON number here means the Decimal was flattened through float."""
    token = login_via_web(web, CLIENT_A)
    r = httpx.get(
        f"{web}/api/v1/dashboard/summary",
        params={"property_id": "prop-001"},
        headers={"Authorization": f"Bearer {token}"},
        timeout=10.0,
    )
    raw = json.loads(r.text)
    assert isinstance(raw["total_revenue"], str), f"got {type(raw['total_revenue'])}"
    assert raw["total_revenue"] == str(SEED[("prop-001", TENANT_A)]["total"])
    assert raw["reservations_count"] == 4


@pytest.mark.parametrize("creds,tenant", [(CLIENT_A, TENANT_A), (CLIENT_B, TENANT_B)])
def test_e2e_property_list_is_scoped_to_the_caller(web, creds, tenant):
    token = login_via_web(web, creds)
    r = httpx.get(f"{web}/api/v1/properties", headers={"Authorization": f"Bearer {token}"}, timeout=10.0)
    assert r.status_code == 200, r.text
    assert {p["id"] for p in r.json()["properties"]} == OWNED[tenant]


def test_e2e_shared_property_id_carries_each_tenants_own_name(web):
    """Both tenants own a `prop-001`; the dashboard used to label tenant-b's as
    "Beach House Alpha", which is tenant-a's name for their own property."""
    names = {}
    for creds, tenant in ((CLIENT_A, TENANT_A), (CLIENT_B, TENANT_B)):
        token = login_via_web(web, creds)
        r = httpx.get(f"{web}/api/v1/properties", headers={"Authorization": f"Bearer {token}"}, timeout=10.0)
        names[tenant] = next(p["name"] for p in r.json()["properties"] if p["id"] == "prop-001")

    assert names[TENANT_A] != names[TENANT_B], f"both tenants see {names[TENANT_A]!r} for prop-001"


# --- logout revocation through the real container (§13) ----------------------


def test_e2e_logout_actually_revokes_the_token_end_to_end(web):
    """Mints its own token so the shared session fixtures stay valid."""
    token = login_via_web(web, CLIENT_B)
    headers = {"Authorization": f"Bearer {token}"}

    assert httpx.get(f"{web}{ME_PATH}", headers=headers, timeout=10.0).status_code == 200
    assert httpx.post(f"{web}{LOGOUT_PATH}", headers=headers, timeout=10.0).status_code == 200

    assert httpx.get(f"{web}{ME_PATH}", headers=headers, timeout=10.0).status_code == 401, (
        "token still authenticates after logout"
    )
    r = httpx.get(
        f"{web}/api/v1/dashboard/summary", params={"property_id": "prop-004"}, headers=headers, timeout=10.0
    )
    assert r.status_code == 401, "revoked token can still read revenue data"
