/**
 * §15 - the session token is wiped on reload.
 *
 * Two compounding defects:
 *
 * (a) localStorageManager.ts's clearAllExceptEssentials() / migrateV1ToV2()
 *     preserved keys by matching `key.includes('supabase') || key.includes('sb-')`
 *     - Supabase-era code left behind by the migration to localAuthClient.
 *     This application writes no such key; its session lives under
 *     `base360-auth-token` (localAuthClient's storage key). So the "preserve
 *     essentials" step preserved nothing, and any run of the "first visit /
 *     unknown version" migration path destroyed the session token.
 *
 * (b) The version marker (`app_storage_version`) used to be written as a bare
 *     string ("2.0.0"), which is not valid JSON. StorageHealthChecker's
 *     periodic health check (utils/StorageHealthChecker.ts, checkForCorruption)
 *     treats any localStorage value that fails JSON.parse as corrupted and
 *     deletes it - so the version marker was silently removed about 5 seconds
 *     into every page view (its automatic health-monitoring timer). The next
 *     reload then found no version key, treated itself as a first-time visit,
 *     and re-ran (a)'s essentials-only wipe - destroying the session token
 *     that (a) alone would only destroy on a genuine first visit.
 *
 *     This was confirmed against the live app (not a mock): instrumenting
 *     Storage.prototype.removeItem showed
 *     `StorageHealthChecker.fixCorruptedItems` removing `app_storage_version`
 *     via `autoFixIssues`, not any code that runs on the login path itself.
 *     (The original hypothesis in FINDINGS.md §15(b) - "something on the
 *     login path clears app_storage_version" - was not what live
 *     instrumentation found; login itself never touches that key.)
 *
 * These tests exercise the real LocalStorageManager singleton (module default
 * export) and, for (b), the real StorageHealthChecker - not mocks of either -
 * since that's where the destructive behaviour lived.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

const AUTH_STORAGE_KEY = 'base360-auth-token';
const VERSION_KEY = 'app_storage_version';

function seedSessionToken() {
  localStorage.setItem(
    AUTH_STORAGE_KEY,
    JSON.stringify({ access_token: 'valid-token-123', token_type: 'bearer', user: { id: 'user-sunset' } })
  );
}

/** lib/supabase.ts validates any stored session against the real backend as
 * a module-load side effect (`supabase.auth.getSession().then(...)`), and
 * this environment has a live backend reachable at localhost:8000. Without
 * stubbing fetch, that side effect sends our fake token to the real /auth/me
 * endpoint, gets a genuine 401, and localAuthClient correctly (see §8)
 * deletes it - which has nothing to do with the migration logic under test
 * here and would corrupt these assertions. Stub fetch to keep every test
 * isolated from the network. */
function stubFetchOk() {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
}

/** Fresh module graph per test: LocalStorageManager runs its migration in its
 * constructor as a module-level side effect, so storage must be seeded
 * *before* the module is imported, and each test needs a fresh singleton. */
async function importLocalStorageManager() {
  vi.resetModules();
  return import('../localStorageManager');
}

describe('finding 15 - session survives storage migration', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', 'http://localhost:8000');
    stubFetchOk();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('test_finding_15_session_token_survives_migration_when_version_key_is_absent', async () => {
    // This is the exact scenario from the live clickthrough: a valid session
    // token in storage, but no app_storage_version key (because it was wiped
    // by the mechanism in (b), or this is simply a first-ever visit).
    seedSessionToken();
    expect(localStorage.getItem(VERSION_KEY)).toBeNull();

    await importLocalStorageManager();

    expect(localStorage.getItem(AUTH_STORAGE_KEY)).not.toBeNull();
    expect(JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY)!).access_token).toBe('valid-token-123');
  });

  it('test_finding_15_migration_still_clears_genuinely_stale_non_essential_data', async () => {
    // The fix must not simply disable the migration - it should still sweep
    // deprecated/stale keys, just never the session token.
    seedSessionToken();
    localStorage.setItem('cache_old_thing', 'stale-value');
    localStorage.setItem('temp_scratch', 'stale-value');
    localStorage.setItem('some_unrelated_leftover_key', 'stale-value');

    await importLocalStorageManager();

    expect(localStorage.getItem(AUTH_STORAGE_KEY)).not.toBeNull();
    expect(localStorage.getItem('cache_old_thing')).toBeNull();
    expect(localStorage.getItem('temp_scratch')).toBeNull();
    expect(localStorage.getItem('some_unrelated_leftover_key')).toBeNull();
  });

  it('test_finding_15_preserve_list_is_derived_from_the_real_auth_client_key_not_a_hardcoded_pattern', async () => {
    // Guards against the two names drifting apart again: whatever
    // localAuthClient actually calls its storage key, localStorageManager
    // must preserve exactly that key - not a hardcoded 'supabase'/'sb-'
    // substring match that happens to name a key nobody writes.
    vi.resetModules();
    const { LOCAL_AUTH_STORAGE_KEY } = await import('../../lib/localAuthClient');
    expect(LOCAL_AUTH_STORAGE_KEY).toBe(AUTH_STORAGE_KEY);

    // A key that matches the old hardcoded pattern but is NOT the real auth
    // key must not survive the wipe - proving the preserve list no longer
    // keys off 'supabase'/'sb-' substrings.
    localStorage.setItem('sb-some-project-auth-token', 'leftover-supabase-value');
    seedSessionToken();

    await importLocalStorageManager();

    expect(localStorage.getItem(AUTH_STORAGE_KEY)).not.toBeNull();
    expect(localStorage.getItem('sb-some-project-auth-token')).toBeNull();
  });

  it('test_finding_15_first_ever_visit_completes_without_error_and_sets_the_version', async () => {
    expect(localStorage.length).toBe(0);

    await expect(importLocalStorageManager()).resolves.toBeDefined();

    expect(localStorage.getItem(VERSION_KEY)).not.toBeNull();
    // The version marker must be valid JSON (see (b)) - a bare "2.0.0" string
    // fails JSON.parse and gets treated as corrupted data by
    // StorageHealthChecker's health sweep.
    expect(() => JSON.parse(localStorage.getItem(VERSION_KEY)!)).not.toThrow();
    expect(JSON.parse(localStorage.getItem(VERSION_KEY)!)).toBe('2.0.0');
  });

  it('test_finding_15_version_marker_survives_the_storage_health_checkers_corruption_sweep', async () => {
    // The actual invariant behind (b): the version marker must be encoded so
    // that StorageHealthChecker - which deletes any value that fails
    // JSON.parse as "corrupted" - never flags it. This is what actually
    // clears app_storage_version in the live app; it is not touched by the
    // login path itself.
    await importLocalStorageManager();
    expect(localStorage.getItem(VERSION_KEY)).not.toBeNull();

    const { storageHealthChecker } = await import('../StorageHealthChecker');
    await storageHealthChecker.performHealthCheck({ autoFix: true });

    expect(localStorage.getItem(VERSION_KEY)).not.toBeNull();
  });
});
