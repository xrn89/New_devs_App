/**
 * §7 — login throws on every sign-in, wrong client contract.
 *
 * AuthContext.new.tsx's signIn() used to destructure Supabase's
 * `{ data, error }` envelope from localAuthClient.signInWithPassword(),
 * which actually returns a flat `{ user, session, error }` response
 * (localAuthClient.ts:107-111). `data` was therefore always undefined and
 * `data.session` threw, skipping enrichUserWithTenant()/setUser()/
 * authOptimizer.storeSession() on every successful login.
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signOut: vi.fn(),
  storeSession: vi.fn(),
  clearSession: vi.fn(),
  tryRecover: vi.fn(),
  clearStoredSession: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  extractTenantFromSession: vi.fn(),
}));

vi.mock('../../lib/supabase', () => ({
  supabase: {
    auth: {
      signInWithPassword: mocks.signInWithPassword,
      getSession: mocks.getSession,
      onAuthStateChange: mocks.onAuthStateChange,
      signOut: mocks.signOut,
    },
  },
}));

vi.mock('../../utils/authOptimizer', () => ({
  authOptimizer: {
    storeSession: mocks.storeSession,
    clearSession: mocks.clearSession,
  },
}));

vi.mock('../../utils/sessionRecovery', () => ({
  sessionRecovery: {
    tryRecover: mocks.tryRecover,
    clearStoredSession: mocks.clearStoredSession,
  },
}));

vi.mock('../../utils/SessionPersistenceManager', () => ({
  sessionPersistenceManager: {
    start: mocks.start,
    stop: mocks.stop,
  },
}));

vi.mock('../../utils/jwtUtils', () => ({
  extractTenantFromSession: mocks.extractTenantFromSession,
}));

import { AuthProvider, useAuth } from '../AuthContext.new';

const validUser = {
  id: 'user-sunset',
  email: 'sunset@propertyflow.com',
  app_metadata: { tenant_id: 'tenant-a' },
  user_metadata: {},
};

const validSession = {
  access_token: 'token-123',
  token_type: 'bearer',
  user: validUser,
};

function wrapper({ children }: { children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

async function renderAuth() {
  const view = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(view.result.current.isLoading).toBe(false));
  return view;
}

describe('finding 07 - login client contract', () => {
  beforeEach(() => {
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    mocks.onAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    mocks.tryRecover.mockResolvedValue(null);
    mocks.extractTenantFromSession.mockReturnValue(null);
  });

  it('test_finding_07_signin_flat_response_does_not_surface_the_undefined_data_typeerror', async () => {
    mocks.signInWithPassword.mockResolvedValue({
      user: validUser,
      session: validSession,
      error: null,
    });

    const { result } = await renderAuth();

    let signInResult: { error: Error | null } | undefined;
    await act(async () => {
      signInResult = await result.current.signIn('sunset@propertyflow.com', 'password123');
    });

    // Unfixed code destructures `{ data, error }` from a flat response, so
    // `data` is undefined and `data.session` throws exactly this TypeError,
    // which is then returned as the signIn error.
    expect(signInResult?.error?.message ?? '').not.toMatch(/Cannot read propert(y|ies) of undefined/);
  });

  it('test_finding_07_postlogin_block_runs_setuser_and_populates_tenant', async () => {
    mocks.signInWithPassword.mockResolvedValue({
      user: validUser,
      session: validSession,
      error: null,
    });

    const { result } = await renderAuth();

    await act(async () => {
      await result.current.signIn('sunset@propertyflow.com', 'password123');
    });

    // Post-login block (enrichUserWithTenant + setUser) must run synchronously
    // off the signIn call, not be left for a later onAuthStateChange listener.
    expect(result.current.user).not.toBeNull();
    expect(result.current.user?.tenant_id).toBe('tenant-a');
    expect(result.current.isAuthenticated).toBe(true);
    expect(mocks.storeSession).toHaveBeenCalledWith(validSession);
  });

  it('test_finding_07_genuine_credential_failure_still_surfaces_as_error', async () => {
    const authError = new Error('Invalid login credentials');
    mocks.signInWithPassword.mockResolvedValue({
      user: null,
      session: null,
      error: authError,
    });

    const { result } = await renderAuth();

    let signInResult: { error: Error | null } | undefined;
    await act(async () => {
      signInResult = await result.current.signIn('sunset@propertyflow.com', 'wrong-password');
    });

    expect(signInResult?.error).toBe(authError);
    expect(result.current.user).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
  });

  it('test_finding_07_successful_login_does_not_return_an_error_to_loginpage', async () => {
    mocks.signInWithPassword.mockResolvedValue({
      user: validUser,
      session: validSession,
      error: null,
    });

    const { result } = await renderAuth();

    let signInResult: { error: Error | null } | undefined;
    await act(async () => {
      signInResult = await result.current.signIn('sunset@propertyflow.com', 'password123');
    });

    // LoginPage.tsx does `if (error) throw error` right after calling
    // signIn(). A successful login must hand back a strictly null error so
    // that check never fires and no failure banner is rendered.
    expect(() => {
      if (signInResult?.error) {
        throw signInResult.error;
      }
    }).not.toThrow();
    expect(signInResult?.error).toBeNull();
  });
});
