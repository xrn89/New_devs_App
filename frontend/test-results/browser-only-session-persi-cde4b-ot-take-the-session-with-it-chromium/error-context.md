# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: browser-only.spec.ts >> session persistence across a real reload (§15) >> the storage-version migration does not take the session with it
- Location: e2e/browser-only.spec.ts:85:3

# Error details

```
Error: the storage migration wiped the session token

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

# Page snapshot

```yaml
- generic [ref=f1e3]:
  - generic [ref=f1e4]:
    - generic [ref=f1e5]:
      - generic [ref=f1e6]:
        - generic [ref=f1e7]: PF
        - generic [ref=f1e9]: PropertyFlow
      - button "Collapse sidebar" [ref=f1e10] [cursor=pointer]
    - navigation [ref=f1e14]:
      - button "Dashboard" [ref=f1e15] [cursor=pointer]
    - generic [ref=f1e22]:
      - button [ref=f1e23] [cursor=pointer]:
        - generic [ref=f1e28]:
          - paragraph [ref=f1e29]: sunset@propertyflow.com
          - paragraph [ref=f1e30]: sunset@propertyflow.com
      - button "Logout" [ref=f1e31] [cursor=pointer]
  - generic [ref=f1e36]:
    - banner [ref=f1e37]:
      - button "User menu" [ref=f1e40] [cursor=pointer]:
        - generic [ref=f1e45]: sunset@propertyflow.com
    - main [ref=f1e46]:
      - generic [ref=f1e48]:
        - heading "Property Management Dashboard" [level=1] [ref=f1e49]
        - generic [ref=f1e50]:
          - generic [ref=f1e52]:
            - generic [ref=f1e53]:
              - heading "Revenue Overview" [level=2] [ref=f1e54]
              - paragraph [ref=f1e55]: Monthly performance insights for your properties
            - generic [ref=f1e56]:
              - generic [ref=f1e57]: Select Property
              - combobox [ref=f1e58]:
                - option "Beach House Alpha" [selected]
                - option "City Apartment Downtown"
                - option "Country Villa Estate"
          - generic [ref=f1e61]:
            - generic [ref=f1e63]:
              - heading "Total Revenue" [level=2] [ref=f1e64]
              - generic [ref=f1e65]: $2,250.00
            - generic [ref=f1e67]:
              - generic [ref=f1e68]:
                - paragraph [ref=f1e69]: Property ID
                - paragraph [ref=f1e70]: prop-001
              - generic [ref=f1e71]:
                - paragraph [ref=f1e72]: Reservations
                - paragraph [ref=f1e73]: 4 bookings
```

# Test source

```ts
  8   |  *
  9   |  * NOT here, because already covered:
  10  |  *   nginx routing, bundle inlining, ownership 404s, money-as-a-string on the
  11  |  *   wire, tenant-scoped property names, logout revocation  -> pytest e2e
  12  |  *   month boundaries, cache keys, tenant claim parsing, formatting logic,
  13  |  *   session-recovery units                                  -> vitest
  14  |  */
  15  | import {
  16  |   AUTH_STORAGE_KEY,
  17  |   CLIENT_A,
  18  |   CLIENT_B,
  19  |   FORBIDDEN_MOCK_RENDERS,
  20  |   OWNED_NAMES,
  21  |   expect,
  22  |   login,
  23  |   renderedRevenue,
  24  |   test,
  25  | } from './fixtures';
  26  | 
  27  | test.describe('console health (§7, §8)', () => {
  28  |   test('a cold load of the login page logs no console errors', async ({ page, consoleErrors }) => {
  29  |     // Pre-fix this logged:
  30  |     //   [SessionRecovery] Recovery error: TypeError: Cannot read properties of
  31  |     //   undefined (reading 'split')
  32  |     // before the user had typed anything.
  33  |     await page.goto('/login');
  34  |     await expect(page.locator("button:has-text('Sign in')")).toBeVisible();
  35  |     expect(consoleErrors, `console errors on cold load:\n${consoleErrors.join('\n')}`).toEqual([]);
  36  |   });
  37  | 
  38  |   test('signing in logs no console errors and shows no error banner', async ({ page, consoleErrors }) => {
  39  |     // Pre-fix this logged:
  40  |     //   Login error: TypeError: Cannot read properties of undefined (reading 'session')
  41  |     // and rendered an authentication failure to a user who HAD just been
  42  |     // authenticated - the throw skipped the whole post-login block.
  43  |     await login(page, CLIENT_A);
  44  |     expect(consoleErrors, `console errors during login:\n${consoleErrors.join('\n')}`).toEqual([]);
  45  |     await expect(page.getByText(/authentication failed|invalid credentials/i)).toHaveCount(0);
  46  |   });
  47  | });
  48  | 
  49  | test.describe('loading gate (§9)', () => {
  50  |   test('the dashboard renders well before the 5s emergency timeout', async ({ page, consoleErrors }) => {
  51  |     // Pre-fix `hasEssentialData` never became true, because AppLoadingGate read
  52  |     // `auth.status`, a property AuthContextType does not declare. The gate sat
  53  |     // out its full timeout on EVERY cold load and force-rendered.
  54  |     //
  55  |     // This is the test that jsdom could not give us: L4's unit test passed
  56  |     // against the broken code because its mock invented the same non-existent
  57  |     // `status` field the component was reading.
  58  |     const started = Date.now();
  59  |     await login(page, CLIENT_A);
  60  |     await expect(page.getByText(/TOTAL REVENUE/i)).toBeVisible();
  61  |     const elapsed = Date.now() - started;
  62  | 
  63  |     expect(elapsed, 'dashboard took as long as the 5s gate timeout').toBeLessThan(5000);
  64  |     expect(consoleErrors.filter((e) => e.includes('AppLoadingGate'))).toEqual([]);
  65  |   });
  66  | });
  67  | 
  68  | test.describe('session persistence across a real reload (§15)', () => {
  69  |   test('the stored token survives an ordinary reload', async ({ page }) => {
  70  |     await login(page, CLIENT_A);
  71  |     expect(await page.evaluate((k) => localStorage.getItem(k) !== null, AUTH_STORAGE_KEY)).toBe(true);
  72  | 
  73  |     await page.reload();
  74  |     await expect(page).toHaveURL(/\/dashboard/);
  75  |     expect(
  76  |       await page.evaluate((k) => localStorage.getItem(k) !== null, AUTH_STORAGE_KEY),
  77  |       'token was wiped by the reload',
  78  |     ).toBe(true);
  79  | 
  80  |     await page.reload();
  81  |     await expect(page, 'second reload bounced to /login - session did not persist').toHaveURL(/\/dashboard/);
  82  |     await expect(page.getByText(/TOTAL REVENUE/i)).toBeVisible();
  83  |   });
  84  | 
  85  |   test('the storage-version migration does not take the session with it', async ({ page }) => {
  86  |     // This is the deterministic form of §15, and the one that actually bites.
  87  |     //
  88  |     // localStorageManager runs its migration whenever `app_storage_version` is
  89  |     // missing or stale, and `clearAllExceptEssentials()` then calls
  90  |     // localStorage.clear() while preserving only keys containing 'supabase' or
  91  |     // 'sb-' - Supabase-era names this app has not written since the migration
  92  |     // off Supabase. The session lives under `base360-auth-token`, so the
  93  |     // "preserve essentials" step preserves nothing.
  94  |     //
  95  |     // Removing the version key reproduces exactly that state: a returning user
  96  |     // whose storage predates the current version, or any first run after the
  97  |     // version constant is bumped. The plain-reload test above does NOT cover it,
  98  |     // because a browser that has already visited once has the version key set.
  99  |     await login(page, CLIENT_A);
  100 |     expect(await page.evaluate((k) => localStorage.getItem(k) !== null, AUTH_STORAGE_KEY)).toBe(true);
  101 | 
  102 |     await page.evaluate(() => localStorage.removeItem('app_storage_version'));
  103 |     await page.reload();
  104 | 
  105 |     expect(
  106 |       await page.evaluate((k) => localStorage.getItem(k) !== null, AUTH_STORAGE_KEY),
  107 |       'the storage migration wiped the session token',
> 108 |     ).toBe(true);
      |       ^ Error: the storage migration wiped the session token
  109 |     await expect(page, 'migration wiped the session and bounced to /login').toHaveURL(/\/dashboard/);
  110 |   });
  111 | });
  112 | 
  113 | test.describe('rendered figures and selector (§2, §4, §10)', () => {
  114 |   test('Client A sees only their own properties, with real revenue', async ({ page }) => {
  115 |     await login(page, CLIENT_A);
  116 | 
  117 |     const options = await page.locator('select option').allInnerTexts();
  118 |     expect(options.sort()).toEqual([...OWNED_NAMES.a].sort());
  119 | 
  120 |     // 2250.000 is the true seed total including the timezone-seam booking.
  121 |     // 1,000.00 was the mock value AND the UTC-cut March figure - seeing it here
  122 |     // would mean §4 or §3 regressed.
  123 |     expect(await renderedRevenue(page)).toBe('$2,250.00');
  124 |     await expect(page.getByText(/4 bookings/)).toBeVisible();
  125 |   });
  126 | 
  127 |   test('Client B sees their own property names and none of tenant-a\'s', async ({ page }) => {
  128 |     // Pre-fix the selector was a hardcoded constant listing tenant-a's names to
  129 |     // every tenant, including two properties tenant-b does not own.
  130 |     await login(page, CLIENT_B);
  131 | 
  132 |     const options = await page.locator('select option').allInnerTexts();
  133 |     expect(options.sort()).toEqual([...OWNED_NAMES.b].sort());
  134 |     expect(options).not.toContain('Beach House Alpha'); // tenant-a's name for the shared prop-001
  135 |     expect(options).not.toContain('City Apartment Downtown');
  136 |     expect(options).not.toContain('Country Villa Estate');
  137 |   });
  138 | 
  139 |   test('Client B sees zero revenue on the property they own no reservations for', async ({ page }) => {
  140 |     // The headline privacy symptom: this rendered "USD 1000,00" / 3 bookings -
  141 |     // tenant-a's revenue - for a property tenant-b has no reservations on.
  142 |     await login(page, CLIENT_B);
  143 |     expect(await renderedRevenue(page)).toBe('$0.00');
  144 |     await expect(page.getByText(/0 bookings/)).toBeVisible();
  145 |   });
  146 | 
  147 |   test('no rendered figure anywhere matches the old mock table (§4)', async ({ page }) => {
  148 |     await login(page, CLIENT_B);
  149 |     for (const name of OWNED_NAMES.b) {
  150 |       await page.locator('select').selectOption({ label: name });
  151 |       await expect(page.getByText(/TOTAL REVENUE/i)).toBeVisible();
  152 |       const shown = await renderedRevenue(page);
  153 |       // prop-004 and prop-005 legitimately equal their mock values, since the
  154 |       // mock table was seeded from real data - so assert on the one property
  155 |       // where mock and truth diverge.
  156 |       if (name === 'Mountain Lodge Beta') {
  157 |         expect(FORBIDDEN_MOCK_RENDERS.some((m) => shown.includes(m))).toBe(false);
  158 |       }
  159 |     }
  160 |   });
  161 | 
  162 |   test('currency renders with a symbol and period decimals, not a locale comma', async ({ page }) => {
  163 |     // Pre-fix: toLocaleString(undefined, ...) used the BROWSER's locale while the
  164 |     // currency label was hardcoded USD, so a European visitor saw "USD 1000,00".
  165 |     await page.context().addInitScript(() => {
  166 |       Object.defineProperty(navigator, 'language', { get: () => 'de-DE' });
  167 |       Object.defineProperty(navigator, 'languages', { get: () => ['de-DE', 'de'] });
  168 |     });
  169 |     await login(page, CLIENT_A);
  170 |     const shown = await renderedRevenue(page);
  171 |     expect(shown, `rendered as ${shown} under a de-DE browser`).toBe('$2,250.00');
  172 |   });
  173 | });
  174 | 
  175 | test.describe('logout (§13)', () => {
  176 |   test('logging out returns to /login, clears storage and logs no errors', async ({ page, consoleErrors }) => {
  177 |     // Pre-fix, logout additionally threw:
  178 |     //   [SessionRecovery] Failed to clear stored session: TypeError: ... 'split'
  179 |     await login(page, CLIENT_A);
  180 |     await page.locator("button:has-text('Logout')").click();
  181 | 
  182 |     await expect(page).toHaveURL(/\/login/);
  183 |     expect(await page.evaluate((k) => localStorage.getItem(k), AUTH_STORAGE_KEY)).toBeNull();
  184 |     expect(consoleErrors, `console errors during logout:\n${consoleErrors.join('\n')}`).toEqual([]);
  185 |   });
  186 | });
  187 | 
```