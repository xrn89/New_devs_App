/**
 * §8 — session recovery dead-ends on an undefined Supabase URL.
 *
 * sessionRecovery.ts used to read `import.meta.env.VITE_SUPABASE_URL` (never
 * defined anywhere in this app) and derive a Supabase-style
 * `sb-<project>-auth-token` localStorage key from it. Since the app never
 * writes such a key - localAuthClient uses its own `base360-auth-token` key -
 * every call to `.split('//')[1]` on the undefined URL threw a TypeError.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  setSession: vi.fn(),
}));

vi.mock('../../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: mocks.getSession,
      setSession: mocks.setSession,
    },
  },
}));

import { sessionRecovery } from '../sessionRecovery';

const AUTH_STORAGE_KEY = 'base360-auth-token';

describe('finding 08 - session recovery', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    mocks.setSession.mockResolvedValue({ error: null });
  });

  it('test_finding_08_recovery_does_not_throw_when_supabase_url_is_undefined', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(sessionRecovery.recoverSession()).resolves.not.toThrow();

    const loggedTypeError = errorSpy.mock.calls.some(([, err]) =>
      String(err).includes("reading 'split'")
    );
    expect(loggedTypeError).toBe(false);
  });

  it('test_finding_08_no_code_path_reads_a_sb_star_auth_token_key', async () => {
    // A real-looking URL so unfixed code can compute the sb-* key without
    // throwing first - otherwise the absence of a read would be an artifact
    // of the earlier crash rather than proof the fallback is gone.
    vi.stubEnv('VITE_SUPABASE_URL', 'https://xyzcompany.supabase.co');
    localStorage.setItem('sb-xyzcompany-auth-token', JSON.stringify({ currentSession: { access_token: 'decoy' } }));
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');

    await sessionRecovery.recoverSession();

    const readSupabaseKey = getItemSpy.mock.calls.some(([key]) => /^sb-.*-auth-token$/.test(key));
    expect(readSupabaseKey).toBe(false);
  });

  it('test_finding_08_recovery_reads_the_key_localauthclient_writes_and_restores_a_stored_session', async () => {
    const storedSession = {
      access_token: 'stored-token-abc',
      token_type: 'bearer',
      user: { id: 'user-sunset', email: 'sunset@propertyflow.com' },
    };
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(storedSession));

    const recovered = await sessionRecovery.recoverSession();

    expect(recovered).not.toBeNull();
    expect(recovered?.access_token).toBe('stored-token-abc');
    expect(mocks.setSession).toHaveBeenCalled();
  });

  it('test_finding_08_clear_stored_session_does_not_throw_on_logout', () => {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ access_token: 'x' }));

    expect(() => sessionRecovery.clearStoredSession()).not.toThrow();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });
});
