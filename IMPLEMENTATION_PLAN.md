# Implementation Plan: Property Revenue Dashboard Fixes

Companion to [FINDINGS.md](FINDINGS.md). FINDINGS states *what is broken*; this states *who fixes
what, in what order, and how we know it worked*.

Five lanes, file-disjoint by construction, executed by parallel agents. Verification is sequential
and happens after all lanes merge.

---

## Scope decisions

Three calls were made before planning, because they change lane content or lane ordering:

1. **§3 timezone / §6 monthly stub — fix the function, do not add an API surface.**
   `calculate_monthly_revenue` is implemented correctly (real query, `tenant_id` parameter,
   `zoneinfo` boundaries from `properties.timezone`) and covered by unit tests. No new query
   parameter on `/dashboard/summary`. This keeps the change inside the assignment's *"Do NOT rebuild
   the system"* constraint while still fixing the planted bug; the tests are the demonstration.

2. **Off-critical-path findings are in scope.** §7, §8, §9, §11, §12, §13 and the minors do not map
   to a reported client complaint, but they run in lanes parallel to the backend work, so they cost
   no wall clock — and §7/§9 are visible on every screen recording of the app.

3. **§12 is off the critical path but gated on it.** Fixing it switches on a request cache that has
   never once executed. That cache must be proven tenant-scoped and proven to reset on identity
   change *before* it is allowed to engage — see the L3 gate. §13 is independent hardening and
   blocks nothing.

---

## Critical path

The assignment reports three complaints. Findings map to them as follows.

| § | Complaint | On critical path |
|---|---|---|
| §5 pool reads settings that do not exist | A — wrong numbers | **Yes — root cause, blocks everything** |
| §4 mock fallback served as real | A — wrong numbers | **Yes — serves the disputed figures** |
| §3 month boundaries in wrong timezone | A — "March totals" | **Yes by intent** (dead code today, see below) |
| §6 `calculate_monthly_revenue` is a stub | A — "March totals" | **Yes — the gate that makes §3 live** |
| §1 cache key omits tenant | B — privacy | **Yes** |
| §10 no property ownership check | B — privacy | **Yes — deterministic half of the leak** |
| §2 `Decimal` → `float` | finance — "few cents" | **Yes** |
| §7 login client contract | — | No (UX; included anyway) |
| §8 session recovery dead Supabase path | — | No (included anyway) |
| §9 fixed 5s cold-load gate | — | No (falls out of §7) |
| §11 API base empty in Docker build | — | No (profile page, not revenue) |
| §12 frontend request cache never engages | — | No — but gated, see below |
| §13 logout does not invalidate the token | — | No (auth hardening; compounds §10) |
| Minors | — | No (included anyway) |

### Why §3 is the planted Client A bug

`prop-001` / `tenant-a` reservations are all March except `res-tz-1`, at
`2024-02-29 23:30:00+00`. The property's timezone is `Europe/Paris` (UTC+1 in February), so locally
that check-in is **`2024-03-01 00:30` — a March booking**.

```
March under a UTC cut     : 333.333 + 333.333 + 333.334            = 1000.000
March under a Paris cut   : 1000.000 + 1250.000                    = 2250.000   <- Client A's records
mock_data['prop-001']                                              = 1000.00
```

The mock value is *exactly* the UTC-cut March total. The plant is layered: §4's mock masks §3's
timezone error, and §5 keeps §4 firing on every request.

**Consequence for verification:** `/dashboard/summary` calls `calculate_total_revenue` (all-time),
not monthly. Once §5 lands, all-time for `prop-001`/`tenant-a` is `2250.000` — which coincidentally
equals the correct March figure. §3 is therefore **not observable through the dashboard**. Its unit
tests are the only proof it is fixed, which is why decision 1 above requires them.

### Why §12 and §13 do not move the critical path

Both were checked against the three complaints and against each other. Neither changes lane
ownership; §12 changes lane *ordering* within L3.

**§12 — cache disabled.** The failure direction is safe. `getTenantId()` returns `null`, every
request bypasses the cache, and every figure on screen is therefore freshly fetched. A permanently
cold cache cannot serve one tenant another's numbers, cannot round money, and cannot shift a month
boundary. It is a performance and hygiene defect, not a correctness one.

What it *is* is a loaded gun. `generateCacheKey()` (`secureApi.ts:366-383`) already interpolates
`tenantId` and a session part, so the key design is sound — but that code has never run in
production, so nothing about it is proven. Two specific hazards, both to be closed inside L3:

- `getUserSessionKey()` reads `payload.sub`, which this token does not carry (it uses `id`), so
  `sessionPart` is `''`. After the tenant fix the key is tenant-scoped but not user-scoped. That is
  acceptable — two users of the same tenant may share — but it must be a deliberate choice, not an
  accident, and §12's own fix (`payload.id ?? payload.sub`) closes it anyway.
- `cachedTenantId` is memoised on a singleton and only reset by `clearCache()`. If it survives a
  logout followed by a login as the *other* client in the same tab, every subsequent cache key
  carries the previous tenant — reintroducing §1's bug class on the frontend. This is the one way
  fixing §12 could make privacy worse, and it is why L3 carries an explicit gate.

Also in that path: `secureApi.ts:184` hardcodes `extractedTenantId = "tenant-a"` for the literal
token `"mock-token-123"`. Narrow enough to be harmless today, wrong enough to delete.

**§13 — logout does not revoke.** Not one of the three complaints; no client reported it. It is a
genuine auth defect and it compounds §10 — a token that outlives its logout can currently read any
tenant's revenue. But the compounding runs one way: §10 is what makes the stale token dangerous, so
§10 stays the priority and shrinks §13's blast radius to the caller's own tenant the moment it
lands. §13 then removes what remains. The two are independent code paths and can be fixed in
parallel.

---

## Frozen contracts

Written verbatim into every agent prompt so no lane blocks on another's output.

```python
# L1 -> L2
calculate_total_revenue(property_id: str, tenant_id: str) -> dict
    {"property_id", "tenant_id", "total": str(Decimal), "currency", "count"}
    Raises on database failure. Never fabricates a result.

calculate_monthly_revenue(property_id: str, tenant_id: str, month: int, year: int) -> Decimal
    Boundaries are local midnight in properties.timezone, converted to UTC.
    Half-open range: check_in_date >= start AND < end.
```

```
# L2 -> L3
GET /api/v1/dashboard/summary?property_id=<id>
    200 {"property_id", "total_revenue": "2250.000", "currency", "reservations_count"}
         ^ total_revenue is a STRING, not a JSON number
    404 when property_id is not owned by the caller's tenant
    403 when the authenticated user carries no tenant_id

GET /api/v1/properties
    200 {"properties": [{"id", "name", "timezone"}]}   tenant-scoped, caller's tenant only
```

---

## Lanes

All five run concurrently. File ownership is exclusive — no two lanes touch the same file.

### L1 — backend-data

**Owns:** `backend/app/core/database_pool.py`, `backend/app/services/reservations.py`,
`backend/requirements.txt`, `backend/tests/` (new)

**Findings:** §5, §4, §3, §6, minors (`print()` → logger, hardcoded currency)

- **§5** — build the engine from `settings.database_url`, rewriting the scheme to
  `postgresql+asyncpg://` since the pool is async. The five `settings.supabase_db_*` attributes do
  not exist on `Settings`; `database_url` does (`backend/app/config.py:12`) and is already supplied
  by `docker-compose.yml:11`.
- **§4** — delete the `mock_data` branch entirely. Log the failure through the module logger and let
  the exception propagate to FastAPI. A failed computation must never be returned or cached.
- **§3** — extract a pure helper `month_bounds(tz: str, year: int, month: int) -> tuple[datetime, datetime]`
  that builds local-midnight boundaries with `zoneinfo.ZoneInfo` and converts to UTC. Look up
  `properties.timezone` for the `(property_id, tenant_id)` pair.
- **§6** — execute the real query against the pooled session the way `calculate_total_revenue` does.
  Add the missing `tenant_id` parameter (the SQL already references `$2` for a value not in scope),
  bind all four parameters, keep the half-open range.
- **Minors** — replace the debug `print()` with the module logger; stop hardcoding `"USD"` — read
  `reservations.currency` and either group by it or reject mixed-currency aggregates rather than
  summing them into one total.
- **Tests** — add `pytest` and `pytest-asyncio` to `requirements.txt`, create `backend/tests/`:
  - `month_bounds` across the Feb 29 → Mar 1 seam for `Europe/Paris`, `America/New_York`, `UTC`
  - `calculate_monthly_revenue('prop-001', 'tenant-a', 3, 2024) == Decimal("2250.000")`
  - a DB failure raises rather than returning a fabricated total

**Gate:** `curl /api/v1/dashboard/summary?property_id=prop-001` as Client A returns `2250.000` with
4 reservations, and the backend log contains no `Database pool initialization failed` or
`Database error for prop-001`.

---

### L2 — backend-api

**Owns:** `backend/app/api/v1/dashboard.py`, `backend/app/services/cache.py`,
`backend/app/api/v1/properties.py` (new), `backend/app/main.py` (router registration line only)

**Findings:** §1, §2 (backend half), §10 (backend half), minor (tenant fail-closed)

- **§1** — namespace the Redis key: `f"revenue:{tenant_id}:{property_id}"`. Belt and braces: assert
  the cached payload's `tenant_id` matches the caller before returning it, so a stale key written
  under the old scheme can never be served. Add an invalidation helper so an amended reservation is
  not invisible for 300 seconds.
- **§2** — remove `float(revenue_data['total'])`. Money stays `Decimal` end to end and serialises as
  a string in the JSON response.
- **§10** — resolve the property against `(id, tenant_id)` before computing anything; return `404`
  when it does not belong to the caller. An unowned ID must never return `200`. Do not cache a 404.
- **§10** — add the tenant-scoped `GET /api/v1/properties` the frontend needs (does not exist today).
- **Minor** — `getattr(current_user, "tenant_id", "default_tenant") or "default_tenant"` silently
  degrades to a shared tenant. Fail closed with `403` instead.

**Gate:** signed in as Client B, `prop-002` and `prop-003` return `404`; `redis-cli KEYS '*'` shows
every key carrying a tenant prefix.

---

### L3 — frontend-ui

**Owns:** `frontend/src/components/Dashboard.tsx`, `frontend/src/components/RevenueSummary.tsx`,
`frontend/src/lib/secureApi.ts`

**Findings:** §10 (frontend half), §2 (frontend half), §12, minors

- **§10** — delete the module-level `PROPERTIES` constant (it lists tenant-a's names to every
  tenant, including two properties tenant-b does not own) and fetch `/api/v1/properties` instead.
- **§2** — `total_revenue` arrives as a string. Drop `Math.round(data.total_revenue * 100) / 100`;
  never re-round in the display layer. Format with
  `Intl.NumberFormat(locale, { style: 'currency', currency: data.currency })` so a European visitor
  no longer sees `USD 1000,00`.
- **§12** — the tenant lives in `app_metadata`, which neither branch of
  `payload.user_metadata?.tenant_id || payload.tenant_id` reads. Read
  `payload.app_metadata?.tenant_id` first, keeping the other two as fallbacks. Drop the UUID
  constraint in `isValidTenantId` (`secureApi.ts:245-249`) — real ids are `tenant-a` / `tenant-b`;
  accept a non-empty opaque string instead. Use `payload.id ?? payload.sub` in `getUserSessionKey()`.
  Delete the hardcoded `extractedTenantId = "tenant-a"` branch at `secureApi.ts:184`.
- **§12 safety** — this switches on a cache that has never executed. Before it engages, confirm
  `clearCache()` **and** `cachedTenantId = null` both fire on sign-in, sign-out and any token
  change. A `cachedTenantId` surviving a client switch in one tab would key every entry to the
  previous tenant — §1's bug, reintroduced on the frontend.
- **Minors** — remove the hardcoded `12%` trend badge rendered as if it were real data; remove
  `debugTenant` / `activeTenant = debugTenant || 'candidate'`; remove the `X-Simulated-Tenant`
  header (no backend reads it, and it invites the assumption that tenancy is client-settable).

**Gate:** a `[API CACHE HIT]` line appears in the console (it never does today), the duplicate
back-to-back `/api/v1/auth/me` call is gone, **and** logging out of Client A and into Client B in
the same tab serves Client B zero cached entries from Client A.

---

### L4 — frontend-auth

**Owns:** `frontend/src/contexts/AuthContext.new.tsx`, `frontend/src/utils/sessionRecovery.ts`,
`frontend/src/utils/persistentSessionRecovery.ts`, `frontend/src/components/AppLoadingGate.tsx`,
`frontend/src/components/LoginPage.tsx`

**Findings:** §7, §8, §9, minor (autocomplete)

- **§7** — `localAuthClient` returns a flat `{ user, session, error }`, not Supabase's
  `{ data, error }` envelope, so `data.session` throws on every sign-in and skips
  `enrichUserWithTenant()`, `setUser()` and `authOptimizer.storeSession()`. Destructure the real
  contract. Audit every other `supabase.auth.*` call site against the method list at
  `frontend/src/lib/localAuthClient.ts:236-241`.
- **§8** — `VITE_SUPABASE_URL` is defined nowhere; the three fallback blocks reach for an
  `sb-<project>-auth-token` key this app never writes. Delete them and read the local client's own
  storage key (`localAuthClient.saveSession`), or defer to the client entirely.
- **§9** — verify `hasEssentialData` now flips true once §7 stops throwing, removing the flat 5s
  cold load. A gate timeout that fires routinely should be logged as an error, not forced past as a
  warning.
- **Minor** — add `autocomplete` attributes to the login email and password inputs.

---

### L5 — build/infra

**Owns:** `frontend/src/lib/apiBase.ts`, `frontend/.dockerignore`, `frontend/Dockerfile`,
`frontend/nginx.conf`, `docker-compose.yml`, `backend/app/core/supabase_connection_pool.py`

**Findings:** §11, minors (nginx SPA fallback, compose runtime env, dead Supabase pool)

- **§11** — `getApiBase()` returns `''` because `.dockerignore` excludes `.env` from the build stage,
  so Vite inlines `undefined`. Give it the fallback chain the rest of the app already uses
  (`VITE_BACKEND_URL || VITE_API_URL || 'http://localhost:8000'`), **and** make the build actually
  receive the value: `ARG` / `ENV VITE_BACKEND_URL` in the Dockerfile plus a `build.args` entry in
  `docker-compose.yml`. Runtime environment variables cannot reach an already-built static bundle.
- **nginx** — `try_files $uri $uri/ /index.html` answers unmatched `/api/*` with `index.html` and a
  `200`, so a wrong API URL looks successful and only fails at `JSON.parse`. Proxy `/api/` to the
  backend so relative URLs are correct by construction; at minimum exclude `/api/` from the SPA
  fallback so a missing route 404s.
- **Minors** — drop the ineffective runtime `VITE_API_URL` env on the nginx container; remove
  `supabase_connection_pool.py`, which fails at every startup with `supabase_url is required` and is
  unused since the migration off Supabase.

---

### L6 — backend-auth

**Owns:** `backend/app/api/v1/login.py`, `backend/app/core/auth.py`,
`backend/app/api/v1/persistent_auth.py`

**Findings:** §13

- **§13** — `POST /api/v1/auth/logout` (`login.py:195-199`) returns success without doing anything,
  so a token captured before logout keeps working for the full 24 hours of its `exp`. Back it with
  real invalidation: the session tables already exist — `persistent_auth.py:260` deactivates all
  sessions for a user — so have the endpoint deactivate the caller's session and call
  `invalidate_user_cache(user_id)` (`auth.py:30`), which exists for exactly this and is never
  called on the logout path. Then reject tokens whose session is gone, otherwise the in-process
  `auth_cache` (`auth.py:19-20`, 30-minute `CACHE_DURATION`) keeps answering for a revoked token.
- **§13** — shorten the 24-hour token lifetime (`login.py:54`) and add a refresh token if sessions
  are meant to be long-lived.
- The `clearStoredSession` throw that logout also trips is L4's, via §8. Do not touch it here.

**Gate:** capture a token, `POST /auth/logout`, then replay `GET /auth/me` and
`GET /dashboard/summary` with that token — both must return `401`, not `200`.

---

## Known ownership gap

`backend/app/database.py` is owned by no lane. It carries 8 references to `supabase_pool`, and
`backend/app/core/auth.py` imports `supabase` from it, so it sits on the authentication path.
Together with the 6 references in `main.py` (L2's file), this makes removing
`supabase_connection_pool.py` a cross-lane change that no single lane can make safely. It is
therefore **deliberately out of scope** for all six lanes and stays as documented-but-unfixed in
FINDINGS.md. It is not on the critical path and blocks nothing.

---

## Merge and verification (sequential, after all lanes)

1. `docker-compose up --build`
2. Drive the dashboard through Playwright as **Client A (sunset@propertyflow.com)** and **Client B
   (ocean@propertyflow.com)**, clicking through the property selector on each.
3. Assert:
   - `prop-001` as Client A → `2250.000` / 4 reservations, formatted as a dollar amount
   - Client B's selector lists only `prop-001` (*Mountain Lodge Beta*), `prop-004`, `prop-005`
   - `prop-002` / `prop-003` as Client B → `404`, not `200`
   - `redis-cli KEYS '*'` → every key tenant-namespaced; no payload carries a foreign `tenant_id`
   - browser console clean: no login `TypeError`, no `SessionRecovery` error, no
     `No valid tenant ID - bypassing cache`, no 5s `AppLoadingGate` timeout
   - `[API CACHE HIT]` appears at least once, and logging A out then B in on the same tab yields no
     cross-tenant cache hit
   - a token captured before logout returns `401` on `/auth/me` after logout
   - Profile page loads for both clients
4. `pytest backend/tests/`
5. Update FINDINGS.md with a post-fix verification table mirroring the two existing runtime passes.
6. Commit.

---

## Execution order

```
        L1 ─┐
        L2 ─┤
        L3 ─┤
        L4 ─┼──> merge ──> docker-compose up ──> Playwright A + B ──> pytest ──> FINDINGS ──> commit
        L5 ─┤
        L6 ─┘
     (parallel)                          (sequential)
```

Suggested fix order within FINDINGS.md (§5 → §4 → §1 → §2 → §3 → §6 → §7 → §8 → §10 → §11) is
preserved *inside* each lane; across lanes it does not apply, because the frozen contracts above
remove the ordering dependencies it was written to respect.

The one ordering rule that does survive is internal to L3: §12's tenant-claim fix must not land
until its cache-reset gate passes. Everything else is order-free.
