# Findings: Property Revenue Dashboard

Investigation of the three reported issues (Client A March mismatch, Client B cross-company
revenue, finance team "few cents off"). All three map to concrete defects in the revenue path:

`dashboard.py` → `services/cache.py` → `services/reservations.py` → Postgres.

Findings §1–§6 are backend; §7–§9, §11 and §12 are frontend defects visible in the browser console
on every page load; §10 and §13 span both layers. Everything below marked **[verified in runtime]** was reproduced against the running
`docker-compose` stack — see [Runtime verification](#runtime-verification) for the method.

---

## 1. Cross-tenant cache leak (privacy — Client B) **[verified in runtime]**

**File:** `backend/app/services/cache.py:13`

```python
cache_key = f"revenue:{property_id}"   # tenant_id missing from key
```

`get_revenue_summary()` receives `tenant_id` and passes it to the query, but the Redis key is
built from `property_id` alone. Property IDs are **not** globally unique — the schema makes the
primary key composite (`database/schema.sql:18`, `PRIMARY KEY (id, tenant_id)`) and the seed data
deliberately reuses one:

```sql
-- database/seed.sql:8-9
('prop-001', 'tenant-a', 'Beach House Alpha',   'Europe/Paris'),
('prop-001', 'tenant-b', 'Mountain Lodge Beta', 'America/New_York'),
```

Whichever tenant requests `prop-001` first populates `revenue:prop-001`; for the next 300 seconds
(`cache.py:27`) the other tenant is served that cached payload — including the foreign
`tenant_id` echoed back in the response body. Intermittent on refresh because it depends on
TTL expiry, which is exactly the symptom reported.

**Reproduced.** After Client A loaded the dashboard, Redis held exactly one key:

```
$ docker compose exec redis redis-cli KEYS '*'
revenue:prop-001
```

Requesting the same property as Client B (Ocean Rentals) returned Sunset's payload:

```
B sees prop-001: {"total_revenue":1000.0,"currency":"USD","reservations_count":3}
```

`tenant-b` has **zero** reservations against `prop-001` in the database, so every figure in that
response belongs to `tenant-a`. Client B's report reproduces on demand, not intermittently.

**Impact:** cross-tenant data disclosure.

**Fix:** namespace the key by tenant, e.g. `f"revenue:{tenant_id}:{property_id}"`. Belt and
braces: assert the cached payload's `tenant_id` matches the caller's before returning it, so a
stale key from the old scheme can never be served.

---

## 2. Decimal money passed through `float` (finance — "off by a few cents") **[verified in runtime]**

**File:** `backend/app/api/v1/dashboard.py:18`

```python
total_revenue_float = float(revenue_data['total'])
```

Revenue is computed and returned as `Decimal` (`reservations.py:68`), then converted to binary
floating point at the API boundary. Amounts are stored as `NUMERIC(10, 3)`
(`database/schema.sql:28`) — three decimal places, sub-cent precision — so the conversion is
lossy in exactly the cases the seed data exercises:

```sql
-- database/seed.sql:24-26, prop-001 / tenant-a
333.333 + 333.333 + 333.334 = 1000.000   -- exact in Decimal
```

Through `float` this no longer lands on a clean value, and the frontend then re-rounds the
already-drifted number from 3 decimals to 2 (`frontend/src/components/RevenueSummary.tsx:64`,
`Math.round(data.total_revenue * 100) / 100`), so sub-cent amounts are silently truncated rather
than reported. The component even ships a "Precision Mismatch Detected" banner
(`RevenueSummary.tsx:107`) that fires on this condition.

The `float` conversion is confirmed on the wire — the API returns a JSON number, not a string:

```
$ curl -s "localhost:8000/api/v1/dashboard/summary?property_id=prop-001" -H "Authorization: Bearer $T"
{"property_id":"prop-001","total_revenue":1000.0,"currency":"USD","reservations_count":3}
```

**Impact:** totals disagree with the clients' own records by small amounts; errors accumulate
across properties and months.

**Fix:** keep money as `Decimal` end to end and serialise it as a string (or a fixed-scale
decimal) in the JSON response. Never round in the display layer beyond formatting; if the
dashboard must show 2 decimals, quantise with `Decimal.quantize(..., ROUND_HALF_UP)` server-side
so the rounding rule is explicit and consistent.

---

## 3. Month boundaries computed in the wrong timezone

**File:** `backend/app/services/reservations.py:10-14`

```python
start_date = datetime(year, month, 1)          # naive — no tzinfo
if month < 12:
    end_date = datetime(year, month + 1, 1)
else:
    end_date = datetime(year + 1, 1, 1)
```

The boundaries are naive datetimes and are compared against `check_in_date`, which is
`TIMESTAMP WITH TIME ZONE` (`database/schema.sql:26`). Properties carry their own timezone
(`properties.timezone`, `schema.sql:16`) and that column is never read, so every month is sliced
on UTC midnight regardless of where the property actually is.

The seed data contains a reservation sitting right on that seam:

```sql
-- database/seed.sql:19
('res-tz-1', 'prop-001', 'tenant-a', '2024-02-29 23:30:00+00', ..., 1250.000);
```

`prop-001` for `tenant-a` is `Europe/Paris` (UTC+1 in February). `2024-02-29 23:30 UTC` is
`2024-03-01 00:30` local — a March check-in by the client's reckoning, but February under a UTC
cut. That is **1250.00 that would go missing from Client A's March total**.

> **Runtime caveat:** this bug is latent, not active. The only caller of these boundaries is
> `calculate_monthly_revenue`, which returns a placeholder before running any query (§6), so it
> is dead code today. Client A's *current* mismatch is caused by §5 → §4, not by this. Fix it
> anyway — it becomes live the moment §6 is implemented.

**Impact:** revenue lands in the wrong month for any booking within the UTC offset of a month
boundary. Worse near DST changes, and worse still for `America/New_York` (UTC-4/-5), where the
window shifts the other way.

**Fix:** look up `properties.timezone` for the `(property_id, tenant_id)` pair, build the month
boundaries as local midnight in that zone with `zoneinfo.ZoneInfo`, then convert to UTC for the
query. Use a half-open range (`>= start AND < end`) — that part is already correct.

---

## 4. Mock fallback data served as real numbers **[verified in runtime]**

**File:** `backend/app/services/reservations.py:88-108`

```python
except Exception as e:
    print(f"Database error for {property_id} (tenant: {tenant_id}): {e}")
    mock_data = {
        'prop-001': {'total': '1000.00', 'count': 3},
        ...
    }
```

Any database failure — connection loss, timeout, bad credentials — is swallowed and answered with
hardcoded per-property figures. The fallback is keyed on `property_id` only, so it ignores tenancy
entirely and hands `tenant-b` numbers derived from `tenant-a`'s data for the shared `prop-001`.
The fabricated result is then written into Redis by the caller (`cache.py:27`) and served as
authoritative for the next five minutes.

**This branch is firing on every single request** — see §5. Nothing on the dashboard has ever come
from the database. The numbers Client A is disputing are literally the hardcoded test values:

| Source | prop-001 total | reservations |
|---|---|---|
| Dashboard / API | `1000.00` | 3 |
| `mock_data['prop-001']` | `1000.00` | 3 |
| **Database (`tenant-a`)** | **`2250.000`** | **4** |

```
$ docker compose exec db psql -U postgres -d propertyflow \
    -c "select tenant_id, property_id, count(*), sum(total_amount) from reservations
        where property_id='prop-001' group by 1,2;"
 tenant_id | property_id | count |   sum
-----------+-------------+-------+----------
 tenant-a  | prop-001    |     4 | 2250.000
```

This is the direct answer to Client A: *"the revenue numbers don't match our internal records."*
They don't match because they aren't their records.

**Impact:** silent data corruption with no signal to the caller — the most dangerous failure mode
here, since the dashboard looks healthy while reporting invented revenue.

**Fix:** delete the mock branch. Let the failure surface as a `503` (or propagate the exception to
FastAPI's handler), log it properly via the module logger, and never cache a failed computation.
Had this branch not existed, §5 would have been a loud startup failure instead of a silent
year of wrong numbers.

---

## 5. Database pool misconfigured — reads settings that do not exist **[verified in runtime]**

**File:** `backend/app/core/database_pool.py:18`

```python
database_url = f"postgresql+asyncpg://{settings.supabase_db_user}:{settings.supabase_db_password}@{settings.supabase_db_host}:{settings.supabase_db_port}/{settings.supabase_db_name}"
```

None of those five attributes exist on `Settings`. The actual setting is a single
`database_url` (`backend/app/config.py:12`), already defaulted to
`postgresql://postgres:postgres@db:5432/propertyflow` and already supplied by
`docker-compose.yml:11` as `DATABASE_URL`. The pool therefore raises `AttributeError` on every
initialisation attempt, `db_pool.session_factory` stays unset, `calculate_total_revenue` raises
`"Database pool not available"`, and control lands in the mock branch of §4.

Backend log, on every dashboard request:

```
ERROR:app.core.database_pool:❌ Database pool initialization failed: 'Settings' object has no attribute 'supabase_db_user'
Database error for prop-001 (tenant: tenant-a): Database pool not available
```

**Impact:** the root cause of every wrong number on the dashboard. No revenue figure served by the
API has ever touched the database.

**Fix:** build the engine from `settings.database_url`, swapping the driver to `asyncpg`
(`postgresql+asyncpg://`) since the pool is async. Verify by asserting that `prop-001` returns
`2250.000` / 4 reservations afterwards.

> **Not one line — three.** Correcting the settings reference only moves the failure. Two further
> defects in the same file sit behind it, each of which alone keeps the pool dead:
>
> ```
> ArgumentError: Pool class QueuePool cannot be used with asyncio engine
> TypeError: 'coroutine' object does not support the asynchronous context manager protocol
> ```
>
> `poolclass=QueuePool` (`database_pool.py:22`) is the sync pool; an async engine needs
> `AsyncAdaptedQueuePool`. And `get_session()` (`database_pool.py:47`) is declared `async def` while
> returning `self.session_factory()` unawaited, so it hands back a coroutine — which is not an async
> context manager, breaking the `async with db_pool.get_session()` that both callers use. All three
> had to be fixed before a single row reached the API, which is why the mock branch (§4) had never
> been exercised against a working pool.

*(Related but separate: `supabase_connection_pool` also fails at startup with `supabase_url is
required`. It is not on the revenue path — the app no longer uses Supabase, see §8 — but it
should be removed rather than left failing on every boot.)*

---

## 6. `calculate_monthly_revenue` never queries the database

**File:** `backend/app/services/reservations.py:5-32`

The function builds a SQL string and then returns a placeholder:

```python
return Decimal('0') # Placeholder for now until DB connection is finalized
```

The query is dead code in a comment (`reservations.py:28-30`), and the function's `tenant_id`
parameter does not exist at all — the SQL references `$2` for a value that is never in scope, so
it could not run as written. Monthly reporting therefore reports zero for every property.

**Impact:** the monthly figures the assignment describes as a core feature are not computed.

**Fix:** execute the query against the pooled session the way `calculate_total_revenue` does,
accept `tenant_id` as a parameter, bind it, and apply the timezone-correct boundaries from §3.

---

## 7. Login throws on every sign-in — wrong client contract **[verified in runtime]**

**File:** `frontend/src/contexts/AuthContext.new.tsx:241`

```js
const { data, error } = await supabase.auth.signInWithPassword({ email, password });
...
if (data.session) {                      // TypeError: data is undefined
```

`supabase` is no longer Supabase — it is `localAuthClient`, which returns a **flat** response, not
Supabase's `{ data, error }` envelope:

```js
// frontend/src/lib/localAuthClient.ts:107-111
return { user: data.user, session: session, error: null };
```

So `data` is `undefined` and the property access throws. Browser console on every login:

```
[ERROR] Login error: TypeError: Cannot read properties of undefined (reading 'session')
```

The throw skips the entire post-login block: `enrichUserWithTenant()`, `setUser()`,
`authOptimizer.storeSession()` and the session-persistence restart never run. Login only appears
to work because the independent `onAuthStateChange` → `SIGNED_IN` listener picks the session up a
moment later. The error is then returned to `LoginPage.tsx:39`, which renders an authentication
failure to a user who has in fact just been authenticated.

The knock-on is visible in the same log — the session is registered with an empty tenant, and the
tenant is only recovered later by a fallback API round-trip:

```
[SessionManager] Setting session context: {user_id: user-sunset, tenant_id: , ...}
[AppContext] Composed user updated {..., tenant_id: null, permissions: 0}
[AppContext] ✅ Tenant resolution completed: {final_tenant_id: tenant-a, source: API_fallback}
```

Because tenant is empty during that window, the frontend's own request cache disables itself for
every call (and never re-enables it afterwards — see §12):

```
[API SECURITY] No valid tenant ID - bypassing cache for /api/v1/auth/me
[API SECURITY] No valid tenant ID - bypassing cache for /api/v1/dashboard/summary?property_id=prop-001&_t=...
[API SECURITY] No valid tenant ID - bypassing cache for /api/v1/company-settings
```

**Impact:** a spurious error banner on every successful login, no client-side caching (§12), and tenant
identity established late and by a weaker path than intended.

**Fix:** destructure the actual contract — `const { session, error } = await supabase.auth.signInWithPassword(...)`
— and use `session` directly. Audit the other `supabase.auth.*` call sites for the same envelope
assumption; `localAuthClient.ts:236-241` lists the full set of methods the shim exposes.

---

## 8. Session recovery dead-ends on an undefined Supabase URL **[verified in runtime]**

**Files:** `frontend/src/utils/sessionRecovery.ts:113-114` and `:173-174`,
`frontend/src/utils/persistentSessionRecovery.ts:217`

```js
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;      // undefined
const storageKey = `sb-${supabaseUrl.split('//')[1].split('.')[0]}-auth-token`;
```

`VITE_SUPABASE_URL` is not defined anywhere — `frontend/.env` sets only `VITE_API_URL` and
`VITE_BACKEND_URL`, and `docker-compose.yml:27` passes only `VITE_API_URL`. Console on every page
load, before the user has even typed anything:

```
[SessionRecovery] Attempting to recover session from storage...
[SessionRecovery] No session from getSession, checking localStorage directly...
[ERROR] [SessionRecovery] Recovery error: TypeError: Cannot read properties of undefined (reading 'split')
```

This is Supabase-era code left behind by the migration to `localAuthClient` — it reaches for a
`sb-<project>-auth-token` key that this application never writes.

**Impact:** the localStorage fallback path of session recovery is unreachable; a refresh cannot
restore a session through it. The recovery routine then idles until
`[SessionRecovery] Recovery timeout after 10s`.

**Fix:** delete these three fallback blocks. The local client owns its own storage key
(`localAuthClient.saveSession`) — recovery should read that, or defer to the client entirely.

---

## 9. Cold load blocked for a fixed 5 seconds **[verified in runtime]**

**File:** `frontend/src/components/AppLoadingGate.tsx:30`

```
[AppLoadingGate] Loading state: {authLoading: false, appLoading: false, hasEssentialData: false, ...}
[WARNING] [AppLoadingGate] Loading timeout after 5s, forcing display
[AppLoadingGate] Initial load complete - has essential data or timeout
```

`hasEssentialData` never becomes `true`, so the gate waits out its full timeout and then force-
renders. Downstream of §7 — the essential data is populated in the `signIn` block that throws.

**Impact:** every cold load costs a flat 5 seconds behind a loading gate, and the gate's timeout
has become the normal path rather than the emergency one.

**Fix:** falls out of §7. Afterwards, a timeout that fires routinely should be treated as an
error signal, not a warning to be forced past.

---

## 10. Any tenant can read any property — hardcoded selector, no ownership check **[verified in runtime]**

**Files:** `frontend/src/components/Dashboard.tsx:4-10`, `backend/app/api/v1/dashboard.py:8-16`

The property dropdown is a module-level constant, identical for every tenant:

```js
const PROPERTIES = [
  { id: 'prop-001', name: 'Beach House Alpha' },        // tenant-a
  { id: 'prop-002', name: 'City Apartment Downtown' },  // tenant-a
  { id: 'prop-003', name: 'Country Villa Estate' },     // tenant-a
  { id: 'prop-004', name: 'Lakeside Cottage' },         // tenant-b
  { id: 'prop-005', name: 'Urban Loft Modern' }         // tenant-b
];
```

Every name in that list is the **tenant-a** name from `database/seed.sql:8-13`. Ocean Rentals
(`tenant-b`) owns `prop-001` too, but theirs is called *Mountain Lodge Beta*; the dashboard labels
it *Beach House Alpha* — Sunset's name for their own `prop-001`. Ocean is also offered
`prop-002` and `prop-003`, which exist **only** for `tenant-a`, and no backend layer rejects the
request: `get_dashboard_summary` takes `property_id` straight from the query string and never
checks that the property belongs to `tenant_id`.

Signed in as **ocean@propertyflow.com**, clicking through all five options returned:

| Selected | Owner in DB | API response (as Client B) | tenant-a's real total |
|---|---|---|---|
| prop-001 | a *and* b | `1000.0` / 3 | `2250.000` / 4 (b has **0** reservations) |
| prop-002 | tenant-a only | `4975.5` / 4 | `4975.500` / 4 ← exact match |
| prop-003 | tenant-a only | `6100.5` / 2 | `6100.500` / 2 ← exact match |
| prop-004 | tenant-b | `1776.5` / 4 | — |
| prop-005 | tenant-b | `3256.0` / 3 | — |

For `prop-002` and `prop-003` the figures served to Ocean are Sunset's **real revenue to the
cent** — the mock table (§4) was seeded from tenant-a's data. All five returned `200 OK`.

Redis after that session shows every property cached under a tenant-less key, one of them still
carrying the other tenant's id in the payload that was served to Client B's browser:

```
$ docker compose exec redis redis-cli KEYS '*'
revenue:prop-001  revenue:prop-002  revenue:prop-003  revenue:prop-004  revenue:prop-005

$ redis-cli GET revenue:prop-001
{"property_id": "prop-001", "tenant_id": "tenant-a", "total": "1000.00", ...}   # served to tenant-b
$ redis-cli GET revenue:prop-003
{"property_id": "prop-003", "tenant_id": "tenant-b", "total": "6100.50", ...}   # tenant-a's money, labelled b
```

**Impact:** the second half of Client B's privacy report. §1 leaks another tenant's numbers by
cache timing; this leaks them deterministically, on a plain dropdown click, for properties the
client does not own. Fixing §1 and §4 removes the wrong *values*, but the missing ownership check
stays: a tenant can still enumerate foreign property IDs and get a `200`.

**Fix:** two layers, both needed.
1. Backend: resolve the property against `(id, tenant_id)` before computing anything and return
   `404` when it does not belong to the caller — an unowned ID must never return `200`.
2. Frontend: delete `PROPERTIES` and load the list from a tenant-scoped endpoint (none exists
   today; `GET /api/v1/properties` filtered by `tenant_id` is the missing piece), so each client
   sees their own properties under their own names.

---

## 11. Profile page cannot load — API base URL is empty in the Docker build **[verified in runtime]**

**Files:** `frontend/src/lib/apiBase.ts:3-5`, `frontend/.dockerignore:19`, `frontend/nginx.conf:6`

Opening **Profile** as either client renders *"Failed to Load Profile"*, with this in the console:

```
[ERROR] Error loading profile: SyntaxError: Unexpected token '<', "<!DOCTYPE "... is not valid JSON
```

The request goes to the **frontend** origin, not the API:

```
[GET] http://localhost:3000/api/v1/profile => [200] OK      (content-type: text/html)
```

Chain:

```js
// frontend/src/lib/apiBase.ts
export const getApiBase = (): string => import.meta.env.VITE_BACKEND_URL || '';
```

`VITE_BACKEND_URL` is defined in `frontend/.env`, but `.dockerignore` lists `.env`, so the file
never reaches the build stage (`frontend/Dockerfile:6-7`, `COPY . .` → `npm run build`) and Vite
inlines `undefined`. `getApiBase()` therefore returns `''` and every caller issues a relative URL.
`docker-compose.yml:26` passes `VITE_API_URL` as a *runtime* environment variable to the nginx
container, which cannot affect an already-built static bundle — and nothing reads
`VITE_BACKEND_URL` there at all.

The dashboard escapes this only because `secureApi.ts:33` carries a hardcoded fallback
(`return configuredUrl || 'http://localhost:8000'`); `apiBase.ts` has none.

nginx then turns the mistake into a silent one — `try_files $uri $uri/ /index.html`
(`frontend/nginx.conf:6`) answers the unmatched `/api/v1/profile` with `index.html` and a `200`,
so `response.ok` is true and the failure only surfaces at `JSON.parse`.

The endpoint itself is healthy:

```
$ curl -s localhost:8000/api/v1/profile -H "Authorization: Bearer $T"
{"profile":{"display_name":"ocean", ..., "user_id":"user-ocean"}, "preferences":{...}}   # 200
```

**Impact:** the whole profile screen is dead in the Docker environment, and so is every other
`getApiBase()` caller — `services/profileService.ts`, `hooks/useCityAccessFast.ts`,
`contexts/CityAccessContext.tsx`, `utils/getBackendUrl.ts` — each failing as an unparseable HTML
body rather than a network error.

**Fix:** give `getApiBase()` the same fallback the rest of the app uses
(`import.meta.env.VITE_BACKEND_URL || import.meta.env.VITE_API_URL || 'http://localhost:8000'`),
and make the build actually receive the value — a `build.args` entry in `docker-compose.yml` plus
`ARG`/`ENV VITE_BACKEND_URL` in the Dockerfile, since runtime env cannot reach a static bundle.
Better still, have nginx proxy `/api/` to the backend so relative URLs are correct by
construction; at minimum, exclude `/api/` from the SPA fallback so a missing route 404s instead of
returning HTML with a `200`.

---

## 12. Frontend request cache is permanently disabled — tenant id read from the wrong claim **[verified in runtime]**

**Files:** `frontend/src/lib/secureApi.ts:189`, `:245-249`, `:220`, `backend/app/api/v1/login.py:50`

`[API SECURITY] No valid tenant ID - bypassing cache for ...` fires on **every** request, in both
client sessions, long after the tenant has been resolved:

```
[  474722ms] [AppContext] ✅ Tenant resolution completed: {final_tenant_id: tenant-a, ...}
[  506576ms] [WARNING] [API SECURITY] No valid tenant ID - bypassing cache for /api/v1/dashboard/summary?property_id=prop-004
[  511446ms] [WARNING] [API SECURITY] No valid tenant ID - bypassing cache for /api/v1/dashboard/summary?property_id=prop-005
```

So this is not the transient empty-tenant window of §7 — `SecureAPI` never resolves a tenant at
all, and the `CACHE_TTL` request cache and the pending-request deduplication (`secureApi.ts:56-58`)
are dead code. Three independent reasons, all in the same JWT-parsing path:

```js
// secureApi.ts:189
extractedTenantId = payload.user_metadata?.tenant_id || payload.tenant_id;
```

The token puts the tenant in **`app_metadata`**, which is neither of those:

```json
{"id": "user-sunset", "email": "sunset@propertyflow.com",
 "app_metadata": {"role": "user", "tenant_id": "tenant-a"},
 "user_metadata": {"name": "Sunset Properties Manager"},
 "aud": "authenticated", "exp": 1788265946}
```

Even when read from the right place it would be rejected — `isValidTenantId` demands a UUID
(`secureApi.ts:245-249`) while the real ids are `tenant-a` / `tenant-b`. And
`getUserSessionKey()` (`secureApi.ts:220`) reads `payload.sub`, which this token does not have
either; it uses `id`.

**Impact:** every screen re-fetches on every render — the dashboard issues two identical
`/api/v1/auth/me` calls back to back on each login, visible in the network log. A cache that
announces itself as a security control while never engaging is also a trap: the next person to fix
the tenant claim silently switches on a cache that has never been exercised.

**Fix:** read `payload.app_metadata?.tenant_id` (keeping the other two as fallbacks), drop the UUID
constraint in `isValidTenantId` for a non-empty opaque string, and use `payload.id ?? payload.sub`
in `getUserSessionKey()`. Then verify a `[API CACHE HIT]` line actually appears — it never does
today.

---

## 13. Logout is client-side only — the token stays valid **[verified in runtime]**

**Files:** `backend/app/api/v1/login.py:195-199`, `frontend/src/utils/sessionRecovery.ts` (via §8)

`POST /api/v1/auth/logout` returns success without doing anything:

```python
@router.post("/logout")
async def logout():
    """Logout endpoint"""
    # For JWT-based auth, logout is handled client-side by removing token
    return {"message": "Logged out successfully"}
```

A token captured before logout keeps working afterwards, for the full 24 hours of its `exp`
(`login.py:54`):

```
me before logout: 200
logout:           200
me after logout:  200
summary after logout: {"property_id":"prop-002","total_revenue":4975.5,"reservations_count":4}
```

The backend also caches authentication per token in-process (`app/core/auth.py:19-20`,
`AUTH: Using cached authentication for token ...`), and the `invalidate_user_cache()` helper that
exists for exactly this (`auth.py:30`) is never called on the logout path.

Logout additionally trips the §8 defect a third time, on `signOut`:

```
[Sidebar] Logout clicked
[AuthContext] Storage cleared
[ERROR] [SessionRecovery] Failed to clear stored session: TypeError: Cannot read properties of
        undefined (reading 'split')   at e.clearStoredSession ... at signOut
```

**What does work:** the UI logout is otherwise clean — `SIGNED_OUT` propagates, `ProtectedRoute`
redirects to `/login`, and `localStorage` is left holding only `storage_health` and
`sidebarCollapsed` (no session, no tenant, no token). The failure is confined to the server side
and to that one dead recovery helper.

**Impact:** a leaked or shared token cannot be revoked, and "log out" on a shared machine does not
end the session anywhere but in that browser. Combined with §10, a token that outlives its logout
can still read any tenant's revenue.

**Fix:** back logout with real invalidation — the session tables already exist
(`/api/v1/auth/sessions`, `persistent_auth.py:260` deactivates all sessions for a user), so have
the endpoint deactivate the caller's session and call `invalidate_user_cache(user_id)`; reject
tokens whose session is gone. Shorten the 24-hour lifetime and add a refresh token if sessions are
meant to be long. The `clearStoredSession` throw disappears with §8.

---

## 14. Type checking is switched off in practice — `tsc --noEmit` checks zero files **[verified in runtime]**

**Files:** `frontend/tsconfig.json`, `frontend/tsconfig.app.json`

`frontend/tsconfig.json` carries `"files": []` and nothing but project references:

```json
{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }
```

Without `--build`, `tsc` does not follow references. So the command everyone reaches for reports success by
checking nothing at all:

```
$ npx tsc --noEmit                      # exit 0, no output
$ npx tsc --noEmit --listFiles | wc -l
0                                       # files type-checked
```

Pointed at the config that actually includes `src`, the same tree reports **251 errors**:

```
$ npx tsc --noEmit -p tsconfig.app.json | grep -c "error TS"
251
```

| Code | Count | Meaning |
|---|---|---|
| TS2339 | 88 | property does not exist on type |
| TS6133 | 61 | declared but never read |
| TS2345 | 25 | argument type not assignable |
| TS7006 | 19 | implicit `any` parameter |
| TS2322 | 16 | type not assignable |
| TS2307 | 15 | cannot find module |

`strict: true` is set in `tsconfig.app.json`, so this is not a lax configuration — the compiler is
willing and able. It is simply never pointed at the source.

**This is how §9 shipped.** The second error in the list is the §9 root cause, caught precisely:

```
src/components/AppLoadingGate.tsx(17,28): error TS2339: Property 'status' does not exist on type 'AuthContextType'.
```

The compiler had the answer the whole time. And 88 TS2339s means the same class of defect — reading a
property that does not exist, silently yielding `undefined` — is present across the codebase, not just at
that one line.

**Impact:** the project's own type checker is a no-op, and a `tsc --noEmit` in CI or a pre-commit hook
would pass while every one of these errors stands.

**Fix:** invoke it as `tsc --build` (which honours references) or `tsc --noEmit -p tsconfig.app.json`, and
fail CI on it. The 251 existing errors need a baseline first — fix them in their own change, or record the
current count and ratchet it down — since turning the check on cold would block every commit. Do not
"fix" this by loosening `strict`; the setting is correct and is what makes the check worth having.

---

## 15. The session token is wiped on reload — storage migration preserves Supabase keys **[verified in runtime]**

**Files:** `frontend/src/utils/localStorageManager.ts:237-265`, `:42-56`, `:62-70`

Log in, reload the page, and the session token is gone from `localStorage`:

```
after login  : base360-auth-token, auth_cache_permissions_user-sunset_tenant-a, storage_health, user-sunset::session_metadata
after reload : (base360-auth-token absent)
```

The rendered page can still survive that load on an in-memory session, so it looks fine — but the
*next* reload has nothing to restore and `ProtectedRoute` redirects to `/login`. This is the
intermittent "logged out on refresh" behaviour.

Two defects compound, 28 ms into the page load:

```
[LOG] LocalStorage version mismatch. Current: 2.0.0, Stored: null
[LOG] Migrating localStorage from version null to 2.0.0
[LOG] Cleared localStorage except essential keys {preservedKeys: Array(0)}
```

**(a) The preserve list is Supabase-era.** `clearAllExceptEssentials()` calls `localStorage.clear()`
and restores only keys it considers essential:

```js
if (key && (key.includes('supabase') || key.includes('sb-'))) { ... }
```

This application does not write any key containing `supabase` or `sb-`. Its session lives under
**`base360-auth-token`** (`localAuthClient`'s storage key). So the "preserve essentials" step
preserves nothing — `preservedKeys: Array(0)` — and the wipe takes the session with it. Same
migration residue as §8, in a different file: code still guarding names from a dependency the app
no longer uses.

**(b) When the migration re-runs.** An earlier draft of this finding claimed the login path clears
`app_storage_version`. **That was wrong** — a clean-browser probe shows the version key present both
before and after sign-in, and a token surviving an ordinary reload:

```
AT_LOGIN    : ["sidebarCollapsed","app_storage_version"]
AFTER_LOGIN : ["base360-auth-token", ..., "app_storage_version", "user-sunset::session_metadata"]
AFTER_RELOAD: ["base360-auth-token", ..., "app_storage_version", "user-sunset::session_metadata"]
```

The original observation came from a browser whose storage had been cleared mid-session, so the
version key was absent through no fault of the login flow. The defect in (a) is nonetheless real and
fires whenever the migration runs with a session present: a returning user whose stored version
predates the current one, anyone whose storage was cleared between page loads, and every user the
next time `CURRENT_VERSION` is bumped — which is precisely when a migration is *supposed* to run
safely.

**Impact:** a user whose storage triggers the migration is silently signed out. Not every refresh —
see (b) — but every refresh that follows a version mismatch, and the blast radius is "all users" the
day the version constant changes. A previous fix to `localAuthClient.getSession()`
(which was separately destroying tokens when a validation request failed for any reason, not just a
401/403) was necessary but not sufficient — this second, earlier wipe still runs.

**Fix:** make the preserve list name the keys this application actually writes — at minimum
`localAuthClient`'s storage key — and drive it from that client rather than a hardcoded string
match, so the two cannot drift apart again. A migration whose "essential keys" list cannot see the
session token is worse than no migration at all.

Pinned by `frontend/e2e/browser-only.spec.ts`, which removes the version key with a session present
and asserts the token survives the reload — red against the current code.

---

## Minor issues

| Location | Issue |
|---|---|
| `backend/app/services/reservations.py:16` | `print()` used for debug output; leaks query internals to stdout. Use the module logger. |
| `backend/app/services/reservations.py:73,82,107` | Currency hardcoded `"USD"` while `reservations.currency` exists (`schema.sql:29`). Summing mixed-currency rows into one total would be wrong; either group by currency or convert explicitly. |
| `backend/app/services/cache.py` | No invalidation path. A new or amended reservation is invisible for up to 5 minutes with no way to bust the key. |
| `backend/app/api/v1/dashboard.py:14` | `getattr(current_user, "tenant_id", "default_tenant") or "default_tenant"` silently degrades to a shared tenant instead of failing closed. `authenticate_request` returns an `AuthenticatedUser` so the attribute is present today, but the fallback would mask a regression as a cross-tenant merge. Prefer a hard `401`/`403` when `tenant_id` is absent. |
| `frontend/src/lib/secureApi.ts:1455-1464` | Frontend sends an `X-Simulated-Tenant` header; no backend code reads it. Dead code — remove, or the next reader will assume tenant can be set from the client. |
| `frontend/src/components/RevenueSummary.tsx:84-89` | Hardcoded "12%" trend badge rendered as if it were real data. |
| `frontend/src/components/RevenueSummary.tsx:81` | `toLocaleString(undefined, ...)` formats with the *browser's* locale while the currency label is hardcoded `USD`, so a European visitor sees `USD 1000,00` — a comma decimal separator on a dollar amount. Format with an explicit locale, or use `Intl.NumberFormat(locale, { style: 'currency', currency: data.currency })`. |
| `frontend/src/utils/localStorage*` | `[LocalStorageManager] DEPRECATED: getStorageInfo()` warns twice per load from the app's own code. Migrate the call sites to `getDiagnostics()`. |
| `backend/app/core/supabase_connection_pool.py` | Fails at every startup with `supabase_url is required`. Dead weight since the migration off Supabase, but **not a simple delete**: `supabase_pool` is referenced 6 times in `main.py` (lifespan startup and shutdown, plus three debug endpoints) and 8 times in `database.py`, which `core/auth.py` imports from — so it sits on the authentication path. Removing it is its own change with its own tests, not a line in a bugfix. |
| `frontend/nginx.conf:6` | The SPA fallback answers unmatched `/api/*` paths with `index.html` and a `200`. Any front-end request to a wrong API URL looks successful and fails later as a JSON parse error (§11). Exclude `/api/` from the fallback, or proxy it to the backend. |
| `docker-compose.yml:26` | `VITE_API_URL` is passed as a runtime environment variable to an nginx container serving a pre-built bundle, where it has no effect. Vite values must be supplied as build args (§11). |
| `frontend/src/components/RevenueSummary.tsx:16,20` | `debugTenant` / `activeTenant = debugTenant \|\| 'candidate'` — a client-supplied tenant override left in production code, sent as `X-Simulated-Tenant`. Harmless only because no backend reads the header. Remove both. |
| `frontend/src/components/LoginPage.tsx` | Email and password inputs have no `autocomplete` attributes; Chrome logs `Input elements should have autocomplete attributes (suggested: "current-password")` on every login. |

---

## Runtime verification

Findings marked **[verified in runtime]** were reproduced against the live stack
(`docker-compose up`), driving the dashboard through Playwright as **Client A
(sunset@propertyflow.com)** and cross-checking with direct API, Redis and Postgres queries.

What the browser session produced on a clean load and login:

| Signal | Observation | Finding |
|---|---|---|
| Console error | `Login error: TypeError: Cannot read properties of undefined (reading 'session')` | §7 |
| Console error | `[SessionRecovery] Recovery error: TypeError: ... (reading 'split')` | §8 |
| Console warning ×3 | `[API SECURITY] No valid tenant ID - bypassing cache for ...` | §7 |
| Console warning | `[AppLoadingGate] Loading timeout after 5s, forcing display` | §9 |
| Console warning ×2 | `[LocalStorageManager] DEPRECATED: getStorageInfo()` | Minor |
| Rendered value | `USD 1000,00` — mock data, comma decimal on a USD amount | §4, minor |
| Backend log | `Database pool initialization failed: 'Settings' object has no attribute 'supabase_db_user'` | §5 |
| Backend log | `Database error for prop-001 (tenant: tenant-a): Database pool not available` | §4, §5 |
| `redis-cli KEYS '*'` | `revenue:prop-001` — no tenant in the key | §1 |
| API as Client B | Returned Sunset's `1000.0` / 3 bookings for a property B has no reservations on | §1 |
| `psql` | `tenant-a / prop-001 → 4 rows, 2250.000` vs the `1000.00` / 3 served | §4 |

All network requests returned `200 OK`; nothing here surfaces as a failed request. Both the
privacy leak and the wrong totals are served as healthy responses, which is why neither was caught
before the clients called.

---

### Second pass — Client B (ocean@propertyflow.com)

A second browser session, signed in as **Client B** with `localStorage` cleared first, clicking
through all five properties in the selector and opening the profile page:

| Signal | Observation | Finding |
|---|---|---|
| Console error | `Login error: TypeError: ... (reading 'session')` | §7 — identical to Client A |
| Console error | `[SessionRecovery] Recovery error: TypeError: ... (reading 'split')` | §8 — identical |
| Console error | `Error loading profile: SyntaxError: Unexpected token '<'` | §11 — **new** |
| Console warning ×5 | `[API SECURITY] No valid tenant ID - bypassing cache for ...` | §7, §12 |
| Console warning | `[AppLoadingGate] Loading timeout after 5s, forcing display` | §9 |
| Console log | `[SessionRecovery] Recovery timeout after 10s` | §8 |
| Console warning ×2 | `[LocalStorageManager] DEPRECATED: getStorageInfo()` | Minor |
| Rendered value | `USD 1000,00` / 3 bookings for a property Client B has **no** reservations on | §1, §4, §10 |
| Property selector | Lists tenant-a's property names, including two properties tenant-b does not own | §10 — **new** |
| API, 5 selections | All `200 OK`; `prop-002`/`prop-003` returned tenant-a's revenue to the cent | §10 — **new** |
| Network | `GET localhost:3000/api/v1/profile → 200 text/html` (SPA fallback, not the API) | §11 — **new** |
| `redis-cli KEYS '*'` | Five keys, none namespaced; `revenue:prop-001` holds `"tenant_id": "tenant-a"` | §1 |
| Backend log | `tenant=tenant-b` resolved correctly on every request — the leak is below auth | §1, §4, §10 |

Client B's session reproduces every Client A defect unchanged (they are tenant-independent) and
adds two: the tenant-agnostic property selector with no server-side ownership check (§10), and the
broken profile page (§11). Both were invisible from Client A's account — §10 because Sunset
happens to own the properties it is offered, §11 because nobody had opened the profile page.

---

### Third pass — Client A again, full clickthrough and logout

A third session, signed in as **Client A** after logging Client B out through the UI, selecting
every property and opening the profile page:

| Signal | Observation | Finding |
|---|---|---|
| Console errors | Exactly the same three as Client B — §7 login, §8 recovery, §11 profile | §7, §8, §11 |
| API, prop-004 | `1776.5` / 4 — tenant-b's real total, served to tenant-a | §10, symmetric |
| API, prop-005 | `3256.0` / 3 — tenant-b's real total, served to tenant-a | §10, symmetric |
| Console warning | `No valid tenant ID - bypassing cache` still firing 30s **after** `Tenant resolution completed: tenant-a` | §12 — **new** |
| Logout console | `[SessionRecovery] Failed to clear stored session: TypeError: ... (reading 'split')` at `signOut` | §13, §8 |
| Logout storage | `localStorage` left with only `storage_health`, `sidebarCollapsed`; redirect to `/login` correct | — clean |
| Logout API | `me after logout: 200` with the pre-logout token; `dashboard/summary` still served | §13 — **new** |

The leak in §10 is symmetric: Client A reads Ocean's two properties exactly as Client B read
Sunset's three. No property in the seed data is protected from either client.

Nothing else new surfaced — the property clickthrough and the profile page produce the same
console output for both accounts, which is expected: every remaining defect is tenant-independent.

---

## Suggested fix order

1. **§5 database pool** — nothing else about the numbers can be validated while the API is serving
   hardcoded data. One-line config fix, unblocks everything downstream.
2. **§4 mock fallback** — remove it in the same pass, so a future pool failure is loud instead of
   silent. (§5 before §4 only so there is a working path to fall back *to*.)
3. **§1 cache key** — active data disclosure, smallest change.
4. **§2 Decimal** — correctness of every figure on the page.
5. **§3 timezone** — latent today; becomes live with §6.
6. **§6 monthly stub** — depends on §3 being right first.
7. **§7 login contract** — fixes the spurious error banner, the empty tenant window and (via §9)
   the 5-second cold load in one change. It does *not* restore the request cache; that is §12.
8. **§8 session recovery** — delete the dead Supabase path.
9. **§10 property ownership** — backend check first (`404` for an unowned `property_id`), then the
   tenant-scoped property list that replaces the hardcoded selector. Worth pulling forward next to
   §1 if privacy is the priority; it is the deterministic half of the leak.
10. **§11 API base URL** — one-line fallback restores the profile page and every other
    `getApiBase()` caller; harden the nginx fallback in the same pass.
11. **§13 logout** — invalidate the session server-side and call `invalidate_user_cache()`; the
    session tables needed for it already exist.
12. **§12 request cache** — lowest urgency (it costs performance, not correctness), and worth doing
    last so the cache is switched on only once §1 and §10 make cached tenant data safe.
