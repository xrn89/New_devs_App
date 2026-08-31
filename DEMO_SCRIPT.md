# Loom Demo — Scenario & Voice-Over

Companion to [ASSIGNMENT.md](ASSIGNMENT.md), [FINDINGS.md](FINDINGS.md) and
[IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

**Target length: 8:00–8:30** (assignment cap is 10:00). Voice-over below is written to be read at
~150 words/minute; each segment lists its word budget. A trim plan to reach ~5:30 is at the end.

---

## 0. Before you record

### 0.1 The "before" footage must be captured first

The fixes are not applied yet, and that is the right order: **the broken state is evidence and it is
destroyed by the fix.** Capture segments 2–3 (reproduction) against the current `main`, then apply
the fixes, then capture segments 5–7.

Two ways to hold both states:

| Option | How | Use when |
|---|---|---|
| **Record broken first** (recommended) | Record segments 1–4 now on `main`, stop, implement fixes, record 5–8, stitch in Loom | Cleanest, no branch juggling |
| **Two branches** | `git switch -c fixes`, implement, then `git stash`/`switch main` to re-show the bug live | Only if you want to toggle live on camera |

Do **not** plan to re-break the app on camera to show "before". It costs a minute and reads as
theatre.

### 0.2 Screen layout

Split screen, fixed for the whole recording — do not rearrange mid-take:

```
┌────────────────────────────┬──────────────────────────┐
│  Browser: localhost:3000   │  Terminal (3 tabs)       │
│  DevTools console open,    │  T1: docker compose logs │
│  docked right              │  T2: curl / psql / redis │
│  Network tab one click away│  T3: editor (git diff)   │
└────────────────────────────┴──────────────────────────┘
```

Browser zoom 110–125% — console text must be legible after Loom's compression. Hide bookmarks bar,
close unrelated tabs.

### 0.3 Pre-staged commands

Have these in shell history (press ↑ rather than typing on camera). Export the token once:

```bash
# Client A token
TA=$(curl -s localhost:8000/api/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"sunset@propertyflow.com","password":"client_a_2024"}' | jq -r .access_token)
# Client B token
TB=$(curl -s localhost:8000/api/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"ocean@propertyflow.com","password":"client_b_2024"}' | jq -r .access_token)

# The money shot: B asks for a property B does not own
curl -s "localhost:8000/api/v1/dashboard/summary?property_id=prop-002" -H "Authorization: Bearer $TB" | jq

# Ground truth from Postgres
docker compose exec db psql -U postgres -d propertyflow -c \
 "select tenant_id, property_id, count(*), sum(total_amount) from reservations
  where property_id in ('prop-001','prop-002') group by 1,2 order by 1,2;"

# Cache keys
docker compose exec redis redis-cli KEYS '*'
docker compose exec redis redis-cli GET revenue:prop-001
```

Verify every one of these produces the output you narrate **before** you hit record. If a number
below does not match your machine, read your machine's number, not this script's.

### 0.4 Recording rules

- One take per segment, stitched. Do not attempt a single 8-minute take.
- Never read a file top to bottom on camera. Jump to the line, say what it does, move on.
- Every claim gets a visible artifact: a console line, a `curl` body, a `psql` row. No assertions
  without a screen to point at.

---

## 1. Cold open — the three complaints (0:00–0:35, ~85 words)

**Screen:** ASSIGNMENT.md scrolled to the two client quotes. Then cut to the dashboard.

> Three complaints came in. Sunset Properties says our March revenue doesn't match their books.
> Ocean Rentals says that on refresh they sometimes see another company's numbers. And finance says
> totals are off by a few cents.
>
> Those sound like three unrelated problems. They're not — they're three symptoms of one broken
> layer. I'll show you the reproduction first, then the root causes, then the fixes, then prove the
> fixes hold.

**Note:** do not enumerate thirteen findings here. The video is about three complaints; the full
list lives in FINDINGS.md and you point at it once, at the end.

---

## 2. Reproduce — Client A's wrong numbers (0:35–2:00, ~210 words)

**Screen:** log in as `sunset@propertyflow.com`. Console visible during login.

**Action beat 1 — the login error, ~10 seconds.** Point at it, do not explain it yet:

```
[ERROR] Login error: TypeError: Cannot read properties of undefined (reading 'session')
[WARNING] [AppLoadingGate] Loading timeout after 5s, forcing display
```

> Note the console before we even get to revenue — a TypeError on a login that actually succeeded,
> and a five-second loading gate that times out on every cold load. Park those; I'll come back to
> them.

**Action beat 2 — the number.** Dashboard shows `prop-001`, `USD 1000,00`, 3 bookings.

> Sunset's Beach House Alpha: a thousand dollars, three bookings. Two things are wrong on this line
> before we check the maths. That's a comma decimal separator on a US dollar amount — the component
> formats with the browser's locale while hardcoding the currency label. And the trend badge next to
> it is a hardcoded twelve percent, not real data.

**Action beat 3 — ground truth.** Terminal, run the `psql` query.

```
 tenant_id | property_id | count |   sum
-----------+-------------+-------+----------
 tenant-a  | prop-001    |     4 | 2250.000
```

> The database says four reservations, two thousand two hundred fifty. The dashboard says three and
> a thousand. So Sunset is right — the numbers don't match their records. What I want to know is
> where a thousand comes from, because it isn't a rounding error, it isn't a filter, and it isn't in
> this table.

---

## 3. Reproduce — Client B's privacy report (2:00–2:50, ~130 words)

**Screen:** log out, log in as `ocean@propertyflow.com`. Open the property dropdown.

> Now Ocean Rentals. Here's their property selector — and here's the first problem, before I click
> anything. Ocean owns three properties. This list has five, and every name in it is Sunset's.
> Ocean's prop-001 is called Mountain Lodge Beta; the dashboard is showing them Sunset's name for it.

**Action beat — click `prop-002`.** Then cut to the `curl` as `$TB`.

```json
{"property_id":"prop-002","total_revenue":4975.5,"currency":"USD","reservations_count":4}
```

> prop-002 belongs to Sunset only. Ocean gets a two hundred OK and four thousand nine hundred
> seventy-five fifty — which is Sunset's real revenue for that property, to the cent. No error, no
> four-oh-four. And it's symmetric: signed in as Sunset I can read both of Ocean's properties the
> same way.

> So Ocean's report isn't intermittent. It's every click.

---

## 4. Root causes (2:50–5:00, ~310 words)

Four causes, in dependency order. **Screen: editor, one file per beat, jump straight to the line.**

### 4a. The pool that never opened — `database_pool.py:18` (~35s)

**Screen:** `docker compose logs backend | grep -i "pool\|Database error"`.

```
ERROR: Database pool initialization failed: 'Settings' object has no attribute 'supabase_db_user'
Database error for prop-001 (tenant: tenant-a): Database pool not available
```

> The connection string is built from five settings that don't exist. This app migrated off Supabase;
> `Settings` has exactly one relevant attribute, `database_url`, and docker-compose has been supplying
> it all along. So the pool raises an AttributeError on every startup and no request has ever reached
> Postgres.

### 4b. The mock that hid it — `reservations.py:88` (~40s)

**Screen:** the `except Exception` block with `mock_data`.

> And here's why nobody noticed. Every database failure is caught and answered with a hardcoded
> table. prop-001: a thousand dollars, three bookings. That's the number Sunset is disputing — it's a
> test fixture. The dashboard has never once shown real revenue, and because the fallback returns a
> two hundred, nothing anywhere logged a failure a human would see.
>
> This is the worst failure mode in the codebase: it's silent, and it's confident.

### 4c. The cache key with no tenant — `cache.py:13` (~35s)

**Screen:** `cache_key = f"revenue:{property_id}"`, then `redis-cli KEYS '*'` and one `GET`.

> `tenant_id` arrives in this function and is passed to the query — but the Redis key is built from
> `property_id` alone. Property IDs aren't globally unique; the primary key is composite, and the
> seed data deliberately gives both tenants a prop-001. So whoever asks first populates the key, and
> for the next five minutes the other tenant is served that payload — with the foreign tenant_id
> still in the body.

```
revenue:prop-001 → {"tenant_id": "tenant-a", "total": "1000.00", ...}   # served to tenant-b
```

> That's the intermittent half of Ocean's report — it depends on cache expiry. The deterministic half
> is separate: `get_dashboard_summary` takes property_id straight off the query string and never
> checks it belongs to the caller's tenant. Missing ownership check, plus a property list hardcoded
> in the frontend.

### 4d. Decimal through float — `dashboard.py:18` (~35s)

**Screen:** `total_revenue_float = float(revenue_data['total'])`, then the seed rows.

> Finance's few cents. Revenue is computed as `Decimal` and converted to a binary float at the API
> boundary. Amounts are `NUMERIC(10,3)` — three decimals — and the seed data exercises exactly that:
> 333.333 plus 333.333 plus 333.334. Exact in Decimal, not in float. Then the frontend re-rounds the
> already-drifted number to two places, so sub-cent amounts are truncated rather than reported. The
> component even ships a "Precision Mismatch Detected" banner for this condition.

---

## 5. The timezone bug the numbers were hiding (5:00–5:45, ~110 words)

**Screen:** `reservations.py:10-14` next to `seed.sql:19`.

> One more, and it's the one that answers "March" specifically. Month boundaries are built as naive
> datetimes and compared against a timestamptz column. Properties carry their own timezone and that
> column is never read — so every month is cut at UTC midnight.
>
> Sunset's prop-001 is Europe/Paris. This reservation checks in at February 29th, 23:30 UTC — which
> locally is March 1st, 00:30. A March booking, worth one thousand two hundred fifty, that a UTC cut
> drops into February.
>
> Under a Paris cut, Sunset's March is two thousand two hundred fifty. The mock returned a thousand —
> exactly the UTC-cut total. The plant is layered: the mock masked the timezone bug, and the broken
> pool kept the mock firing.

**Honesty beat — say this, it is the strongest thirty seconds in the video:**

> One caveat I want to be straight about: `calculate_monthly_revenue` returns a placeholder and never
> queries anything, so this timezone code is dead today. The dashboard endpoint is all-time, not
> monthly. That means I can't demonstrate this fix through the UI — the unit tests are the proof, and
> I'll run them in a minute.

---

## 6. The fixes (5:45–7:00, ~190 words)

**Screen:** `git diff --stat`, then jump per file. Show diffs, not whole files.

> Six changes on the critical path.

| Beat | Screen | Line |
|---|---|---|
| Pool | `database_pool.py` diff | > Build the engine from `settings.database_url`, rewriting the scheme to asyncpg. One line — this is the root cause of every wrong number. |
| Mock | `reservations.py` diff | > Delete the mock branch. Log through the module logger, let the exception propagate. A failed computation is never returned and never cached. Had this never existed, the pool bug would have been a loud startup failure instead of a year of quiet wrong numbers. |
| Cache | `cache.py` diff | > Namespace the key by tenant. Belt and braces: assert the cached payload's tenant matches the caller, so a stale key from the old scheme can't be served. |
| Ownership | `dashboard.py` + new `properties.py` | > Resolve the property against id **and** tenant before computing anything — four-oh-four when it isn't yours. And add the tenant-scoped properties endpoint the frontend needed, so each client sees their own properties under their own names. |
| Decimal | `dashboard.py` + `RevenueSummary.tsx` | > Money stays Decimal end to end and serialises as a string. The frontend stops re-rounding and formats with `Intl.NumberFormat` using the currency from the response. |
| Timezone | `reservations.py` + `tests/` | > Month boundaries are local midnight in the property's own timezone, converted to UTC, half-open range. And `calculate_monthly_revenue` now runs the real query with the tenant bound. |

> Everything else — the login TypeError, the dead Supabase session recovery, the profile page, the
> logout that doesn't revoke — is in the same branch, and I'll summarise those at the end.

---

## 7. Prove it (7:00–8:00, ~150 words)

Run these live, in this order. **No narration over a loading spinner** — cut the dead air in Loom.

**7a. Client A's number.**

```bash
curl -s "localhost:8000/api/v1/dashboard/summary?property_id=prop-001" -H "Authorization: Bearer $TA" | jq
# {"property_id":"prop-001","total_revenue":"2250.000","reservations_count":4, ...}
```

> Two thousand two hundred fifty, four reservations — matching the database exactly. And note it's a
> string, not a JSON number: the Decimal survives the wire.

**7b. Ocean can't reach Sunset's property.**

```bash
curl -s -o /dev/null -w '%{http_code}\n' \
  "localhost:8000/api/v1/dashboard/summary?property_id=prop-002" -H "Authorization: Bearer $TB"
# 404
```

> Same request that returned Sunset's revenue two minutes ago. Four-oh-four.

**7c. Cache keys.**

```bash
docker compose exec redis redis-cli KEYS '*'
# revenue:tenant-a:prop-001  revenue:tenant-b:prop-001 ...
```

> Both tenants' prop-001, in separate keys, at the same time.

**7d. The UI, both accounts.** Log in as Ocean: selector now lists three properties, Mountain Lodge
Beta under its own name. Console is clean — no login TypeError, no SessionRecovery error, no
five-second gate.

> And the profile page loads, which it didn't before.

**7e. Tests.**

```bash
pytest backend/tests/ -q
```

> Including the February 29th to March 1st boundary across Paris, New York and UTC, and Sunset's
> March coming out at two thousand two hundred fifty — the timezone fix I couldn't show in the UI.

---

## 8. Wrap (8:00–8:30, ~75 words)

**Screen:** FINDINGS.md table of contents, scrolling slowly.

> To close the loop on the three calls. Sunset's numbers were wrong because they were test fixtures —
> the database connection had never worked. Ocean's leak was two bugs: a cache key missing the tenant,
> and no ownership check at all. Finance's cents were Decimal going through float.
>
> Thirteen findings written up in FINDINGS.md with the reproduction for each, and the ones I haven't
> covered here — the logout that doesn't revoke a token is the one I'd fix next. Thanks.

---

## Trim plan — cutting 8:30 to ~5:30

Cut in this order; each is self-contained.

1. **§5 timezone segment** (−45s) — mention it in one sentence during fixes, keep the pytest run in 7e.
2. **§4d Decimal detail** (−20s) — keep "Decimal through float, three-decimal column", drop the seed arithmetic.
3. **Segment 2 beat 1** (−15s) — drop the console asides, mention them only at the wrap.
4. **§7d UI walkthrough** (−30s) — keep the curls and the tests; show the UI for five seconds, not thirty.
5. **Fix table rows 4–6** (−40s) — narrate as "ownership check, Decimal end to end, timezone-correct boundaries" over a single `git diff --stat`.

Do **not** cut: the psql ground truth (2c), the cross-tenant 200 (3), the mock branch (4b), the 404
(7b). Those four are the video.

---

## Fact-check before recording

Every figure the voice-over speaks, and where it comes from:

| Spoken | Source |
|---|---|
| `2250.000` / 4 reservations, tenant-a prop-001 | FINDINGS §4, psql |
| `1000.00` / 3 — mock and pre-fix dashboard | FINDINGS §4, `reservations.py:88` |
| `4975.5` / 4 for prop-002 served to Ocean | FINDINGS §10 |
| `333.333 + 333.333 + 333.334` | `database/seed.sql:24-26` |
| `2024-02-29 23:30:00+00`, 1250.000, Europe/Paris | `database/seed.sql:19`, `seed.sql:8` |
| March under Paris cut = 2250.000 | IMPLEMENTATION_PLAN, "Why §3 is the planted Client A bug" |
| Ocean owns three properties | `seed.sql` — prop-001, prop-004, prop-005 for tenant-b |

Re-run each command once, on the machine you'll record on, immediately before recording.
