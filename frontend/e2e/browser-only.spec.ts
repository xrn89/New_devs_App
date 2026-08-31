/**
 * Browser-only regressions.
 *
 * Scope rule for this file: a test belongs here ONLY if neither the vitest
 * suite nor the pytest e2e suite can express it. Concretely, that means
 * console output, real navigation and reload, the built bundle executing, and
 * values as actually painted.
 *
 * NOT here, because already covered:
 *   nginx routing, bundle inlining, ownership 404s, money-as-a-string on the
 *   wire, tenant-scoped property names, logout revocation  -> pytest e2e
 *   month boundaries, cache keys, tenant claim parsing, formatting logic,
 *   session-recovery units                                  -> vitest
 */
import {
  AUTH_STORAGE_KEY,
  CLIENT_A,
  CLIENT_B,
  FORBIDDEN_MOCK_RENDERS,
  OWNED_NAMES,
  expect,
  login,
  propertyOptions,
  renderedRevenue,
  test,
} from './fixtures';

test.describe('console health (§7, §8)', () => {
  test('a cold load of the login page logs no console errors', async ({ page, consoleErrors }) => {
    // Pre-fix this logged:
    //   [SessionRecovery] Recovery error: TypeError: Cannot read properties of
    //   undefined (reading 'split')
    // before the user had typed anything.
    await page.goto('/login');
    await expect(page.locator("button:has-text('Sign in')")).toBeVisible();
    expect(consoleErrors, `console errors on cold load:\n${consoleErrors.join('\n')}`).toEqual([]);
  });

  test('signing in logs no console errors and shows no error banner', async ({ page, consoleErrors }) => {
    // Pre-fix this logged:
    //   Login error: TypeError: Cannot read properties of undefined (reading 'session')
    // and rendered an authentication failure to a user who HAD just been
    // authenticated - the throw skipped the whole post-login block.
    await login(page, CLIENT_A);
    expect(consoleErrors, `console errors during login:\n${consoleErrors.join('\n')}`).toEqual([]);
    await expect(page.getByText(/authentication failed|invalid credentials/i)).toHaveCount(0);
  });
});

test.describe('loading gate (§9)', () => {
  test('the dashboard renders well before the 5s emergency timeout', async ({ page, consoleErrors }) => {
    // Pre-fix `hasEssentialData` never became true, because AppLoadingGate read
    // `auth.status`, a property AuthContextType does not declare. The gate sat
    // out its full timeout on EVERY cold load and force-rendered.
    //
    // This is the test that jsdom could not give us: L4's unit test passed
    // against the broken code because its mock invented the same non-existent
    // `status` field the component was reading.
    const started = Date.now();
    await login(page, CLIENT_A);
    await expect(page.getByText(/TOTAL REVENUE/i)).toBeVisible();
    const elapsed = Date.now() - started;

    expect(elapsed, 'dashboard took as long as the 5s gate timeout').toBeLessThan(5000);
    expect(consoleErrors.filter((e) => e.includes('AppLoadingGate'))).toEqual([]);
  });
});

test.describe('session persistence across a real reload (§15)', () => {
  test('the stored token survives an ordinary reload', async ({ page }) => {
    await login(page, CLIENT_A);
    expect(await page.evaluate((k) => localStorage.getItem(k) !== null, AUTH_STORAGE_KEY)).toBe(true);

    await page.reload();
    await expect(page).toHaveURL(/\/dashboard/);
    expect(
      await page.evaluate((k) => localStorage.getItem(k) !== null, AUTH_STORAGE_KEY),
      'token was wiped by the reload',
    ).toBe(true);

    await page.reload();
    await expect(page, 'second reload bounced to /login - session did not persist').toHaveURL(/\/dashboard/);
    await expect(page.getByText(/TOTAL REVENUE/i)).toBeVisible();
  });

  test('the storage-version migration does not take the session with it', async ({ page }) => {
    // This is the deterministic form of §15, and the one that actually bites.
    //
    // localStorageManager runs its migration whenever `app_storage_version` is
    // missing or stale, and `clearAllExceptEssentials()` then calls
    // localStorage.clear() while preserving only keys containing 'supabase' or
    // 'sb-' - Supabase-era names this app has not written since the migration
    // off Supabase. The session lives under `base360-auth-token`, so the
    // "preserve essentials" step preserves nothing.
    //
    // Removing the version key reproduces exactly that state: a returning user
    // whose storage predates the current version, or any first run after the
    // version constant is bumped. The plain-reload test above does NOT cover it,
    // because a browser that has already visited once has the version key set.
    await login(page, CLIENT_A);
    expect(await page.evaluate((k) => localStorage.getItem(k) !== null, AUTH_STORAGE_KEY)).toBe(true);

    await page.evaluate(() => localStorage.removeItem('app_storage_version'));
    await page.reload();

    expect(
      await page.evaluate((k) => localStorage.getItem(k) !== null, AUTH_STORAGE_KEY),
      'the storage migration wiped the session token',
    ).toBe(true);
    await expect(page, 'migration wiped the session and bounced to /login').toHaveURL(/\/dashboard/);
  });
});

test.describe('rendered figures and selector (§2, §4, §10)', () => {
  test('Client A sees only their own properties, with real revenue', async ({ page }) => {
    await login(page, CLIENT_A);

    const options = await propertyOptions(page, OWNED_NAMES.a.length);
    expect(options.sort()).toEqual([...OWNED_NAMES.a].sort());

    // 2250.000 is the true seed total including the timezone-seam booking.
    // 1,000.00 was the mock value AND the UTC-cut March figure - seeing it here
    // would mean §4 or §3 regressed.
    expect(await renderedRevenue(page)).toBe('$2,250.00');
    await expect(page.getByText(/4 bookings/)).toBeVisible();
  });

  test('Client B sees their own property names and none of tenant-a\'s', async ({ page }) => {
    // Pre-fix the selector was a hardcoded constant listing tenant-a's names to
    // every tenant, including two properties tenant-b does not own.
    await login(page, CLIENT_B);

    const options = await propertyOptions(page, OWNED_NAMES.b.length);
    expect(options.sort()).toEqual([...OWNED_NAMES.b].sort());
    expect(options).not.toContain('Beach House Alpha'); // tenant-a's name for the shared prop-001
    expect(options).not.toContain('City Apartment Downtown');
    expect(options).not.toContain('Country Villa Estate');
  });

  test('Client B sees zero revenue on the property they own no reservations for', async ({ page }) => {
    // The headline privacy symptom: this rendered "USD 1000,00" / 3 bookings -
    // tenant-a's revenue - for a property tenant-b has no reservations on.
    await login(page, CLIENT_B);
    expect(await renderedRevenue(page)).toBe('$0.00');
    await expect(page.getByText(/0 bookings/)).toBeVisible();
  });

  test('no rendered figure anywhere matches the old mock table (§4)', async ({ page }) => {
    await login(page, CLIENT_B);
    for (const name of OWNED_NAMES.b) {
      await page.locator('select').selectOption({ label: name });
      await expect(page.getByText(/TOTAL REVENUE/i)).toBeVisible();
      const shown = await renderedRevenue(page);
      // prop-004 and prop-005 legitimately equal their mock values, since the
      // mock table was seeded from real data - so assert on the one property
      // where mock and truth diverge.
      if (name === 'Mountain Lodge Beta') {
        expect(FORBIDDEN_MOCK_RENDERS.some((m) => shown.includes(m))).toBe(false);
      }
    }
  });

  test('currency renders with a symbol and period decimals, not a locale comma', async ({ page }) => {
    // Pre-fix: toLocaleString(undefined, ...) used the BROWSER's locale while the
    // currency label was hardcoded USD, so a European visitor saw "USD 1000,00".
    await page.context().addInitScript(() => {
      Object.defineProperty(navigator, 'language', { get: () => 'de-DE' });
      Object.defineProperty(navigator, 'languages', { get: () => ['de-DE', 'de'] });
    });
    await login(page, CLIENT_A);
    const shown = await renderedRevenue(page);
    expect(shown, `rendered as ${shown} under a de-DE browser`).toBe('$2,250.00');
  });
});

test.describe('logout (§13)', () => {
  test('logging out returns to /login, clears storage and logs no errors', async ({ page, consoleErrors }) => {
    // Pre-fix, logout additionally threw:
    //   [SessionRecovery] Failed to clear stored session: TypeError: ... 'split'
    await login(page, CLIENT_A);
    await page.locator("button:has-text('Logout')").click();

    await expect(page).toHaveURL(/\/login/);
    expect(await page.evaluate((k) => localStorage.getItem(k), AUTH_STORAGE_KEY)).toBeNull();
    expect(consoleErrors, `console errors during logout:\n${consoleErrors.join('\n')}`).toEqual([]);
  });
});
