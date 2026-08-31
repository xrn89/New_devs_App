/**
 * §8 (regression) — a live clickthrough after all six lanes merged found that
 * a valid session was silently destroyed during recovery.
 *
 * localAuthClient.getSession() re-validates the stored token against
 * /api/v1/auth/me on *every* call, and used to clear `base360-auth-token`
 * from localStorage whenever that validation request did not come back
 * `ok` - including a network error or a transient non-auth failure, not
 * just an explicit server rejection. sessionRecovery calls getSession()
 * first on every recovery pass, so a single flaky validation request during
 * a page reload wiped a perfectly good token. The *next* reload then had
 * nothing to restore and ProtectedRoute bounced the user to /login - the
 * "intermittent redirect to /login on navigation" bug.
 *
 * These tests exercise the real localAuthClient (not a mock of it), since
 * that is where the destructive clearing lived.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const AUTH_STORAGE_KEY = 'base360-auth-token';

function seedStoredSession(overrides: Record<string, any> = {}) {
  const session = {
    access_token: 'valid-token-123',
    token_type: 'bearer',
    user: { id: 'user-ocean', email: 'ocean@propertyflow.com' },
    ...overrides,
  };
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  return session;
}

/** Fresh module graph per test: localAuthClient reads localStorage in its
 * constructor, so tests must seed storage *before* importing it, and each
 * test needs its own singleton rather than one reused (and possibly
 * mutated) across tests. */
async function freshImports() {
  vi.resetModules();
  const { sessionRecovery } = await import('../sessionRecovery');
  const { localAuthClient } = await import('../../lib/localAuthClient');
  return { sessionRecovery, localAuthClient };
}

function mockFetch(handler: (url: string, init?: any) => any) {
  const fn = vi.fn(async (url: string, init?: any) => handler(String(url), init));
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('finding 08 - session survives reload', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', 'http://localhost:8000');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('test_finding_08_valid_token_survives_a_recovery_pass_even_when_validation_fails', async () => {
    // The regression: a network failure while validating the token (not a
    // rejection by the server) must never delete a token that was never
    // actually found invalid.
    seedStoredSession();
    mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });

    const { sessionRecovery } = await freshImports();
    await sessionRecovery.recoverSession();

    expect(localStorage.getItem(AUTH_STORAGE_KEY)).not.toBeNull();
    expect(JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY)!).access_token).toBe('valid-token-123');
  });

  it('test_finding_08_recovery_restores_a_valid_stored_session_instead_of_reporting_none_found', async () => {
    seedStoredSession();
    // /me validation is flaky (a transient 503, say) - not an outright
    // rejection - so recovery must fall back to the stored session rather
    // than treating this as "no recoverable session".
    mockFetch(async (url) => {
      if (url.includes('/auth/me')) {
        return { ok: false, status: 503, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({}) };
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const { sessionRecovery } = await freshImports();
    const recovered = await sessionRecovery.recoverSession();

    expect(recovered).not.toBeNull();
    expect(recovered?.access_token).toBe('valid-token-123');
    const noneFoundLogged = logSpy.mock.calls.some(([msg]) =>
      String(msg).includes('No recoverable session found')
    );
    expect(noneFoundLogged).toBe(false);
  });

  it('test_finding_08_recovery_resolves_without_waiting_out_the_10s_timeout', async () => {
    seedStoredSession();
    mockFetch(async () => ({ ok: true, json: async () => ({}) }));

    const { sessionRecovery } = await freshImports();

    const start = Date.now();
    const result = await sessionRecovery.recoverSession();
    const elapsed = Date.now() - start;

    expect(result).not.toBeNull();
    expect(elapsed).toBeLessThan(1000);
  });

  it('test_finding_08_absent_session_reports_no_session_and_does_not_throw', async () => {
    // Nothing seeded in localStorage at all.
    mockFetch(async () => ({ ok: true, json: async () => ({}) }));

    const { sessionRecovery } = await freshImports();

    await expect(sessionRecovery.recoverSession()).resolves.toBeNull();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });

  it('test_finding_08_explicit_sign_out_clears_the_token', async () => {
    seedStoredSession();
    mockFetch(async () => ({ ok: true, json: async () => ({}) }));

    const { localAuthClient } = await freshImports();
    await localAuthClient.signOut();

    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });

  it('test_finding_08_server_rejected_token_is_cleared', async () => {
    seedStoredSession();
    mockFetch(async (url) => {
      if (url.includes('/auth/me')) {
        return { ok: false, status: 401, json: async () => ({ detail: 'invalid token' }) };
      }
      return { ok: true, json: async () => ({}) };
    });

    const { localAuthClient } = await freshImports();
    const { data } = await localAuthClient.getSession();

    expect(data.session).toBeNull();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });
});
