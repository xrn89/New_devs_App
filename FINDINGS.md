# Findings: Property Revenue Dashboard

Investigation of the three reported issues (Client A March mismatch, Client B cross-company
revenue, finance team "few cents off"). All three map to concrete defects in the revenue path:

`dashboard.py` → `services/cache.py` → `services/reservations.py` → Postgres.

Findings §1–§6 are backend; §7–§9 are frontend defects visible in the browser console on every
page load. Everything below marked **[verified in runtime]** was reproduced against the running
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
(`postgresql+asyncpg://`) since the pool is async. One line. Verify by asserting that
`prop-001` returns `2250.000` / 4 reservations afterwards.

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
every call:

```
[API SECURITY] No valid tenant ID - bypassing cache for /api/v1/auth/me
[API SECURITY] No valid tenant ID - bypassing cache for /api/v1/dashboard/summary?property_id=prop-001&_t=...
[API SECURITY] No valid tenant ID - bypassing cache for /api/v1/company-settings
```

**Impact:** a spurious error banner on every successful login, no client-side caching, and tenant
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
| `backend/app/core/supabase_connection_pool.py` | Fails at every startup with `supabase_url is required`. Unused since the migration off Supabase — remove it. |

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

## Suggested fix order

1. **§5 database pool** — nothing else about the numbers can be validated while the API is serving
   hardcoded data. One-line config fix, unblocks everything downstream.
2. **§4 mock fallback** — remove it in the same pass, so a future pool failure is loud instead of
   silent. (§5 before §4 only so there is a working path to fall back *to*.)
3. **§1 cache key** — active data disclosure, smallest change.
4. **§2 Decimal** — correctness of every figure on the page.
5. **§3 timezone** — latent today; becomes live with §6.
6. **§6 monthly stub** — depends on §3 being right first.
7. **§7 login contract** — fixes the spurious error banner, the empty tenant window, the disabled
   frontend cache and (via §9) the 5-second cold load in one change.
8. **§8 session recovery** — delete the dead Supabase path.
