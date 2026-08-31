/**
 * §9 (re-verified after the six earlier lanes merged) — a live browser
 * clickthrough showed the "Loading timeout after 5s" error still fires on
 * EVERY cold load, login page included, before anyone has typed anything.
 *
 * Root cause: `AppLoadingGate.tsx` computed
 *   const authLoading = auth.status === 'initializing';
 * but `AuthContextType` (AuthContext.new.tsx) has no `status` field - only
 * `isLoading` / `isAuthenticated`. `auth.status` is therefore always
 * `undefined`, `authLoading` is always `false`, and the gate never reflects
 * that auth is still initializing. On top of that, `hasEssentialData` was
 * `permissions.length > 0 || modules.size > 0` with no allowance for the
 * unauthenticated case (e.g. the login page, which has no essential data to
 * fetch by definition), so an unauthenticated cold load waited out the full
 * 5s timeout every time.
 *
 * These tests use fake timers and assert the gate settles WITHOUT the 5s
 * timeout ever firing - advancing time only far enough to prove promptness,
 * then separately proving the timeout still works when data genuinely never
 * arrives.
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  useAppContext: vi.fn(),
  useAuth: vi.fn(),
}));

vi.mock('../../contexts/AppContext', () => ({
  useAppContext: mocks.useAppContext,
}));

vi.mock('../../contexts/AuthContext.new', () => ({
  useAuth: mocks.useAuth,
}));

import AppLoadingGate from '../AppLoadingGate';

function renderGate() {
  return render(
    <AppLoadingGate>
      <div>content</div>
    </AppLoadingGate>
  );
}

function timeoutLoggedIn(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.some((call) => String(call[0]).includes('Loading timeout after 5s'));
}

describe('finding 09 - AppLoadingGate reads real auth state and opens without a spurious timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('test_finding_09_authLoading_genuinely_reflects_auth_still_initializing', () => {
    // Auth is mid-initialization: isLoading true, isAuthenticated still false
    // (its default before a session check resolves either way).
    mocks.useAuth.mockReturnValue({ isLoading: true, isAuthenticated: false });
    mocks.useAppContext.mockReturnValue({
      isLoading: true,
      modules: new Set<string>(),
      permissions: [],
      refreshData: vi.fn().mockResolvedValue(undefined),
    });

    // The gate logs its derived state on every render via a dedicated
    // effect; that log is the most direct window onto what `authLoading`
    // actually evaluated to, without depending on shouldShowLoading's
    // render output (this component always renders children and defers the
    // loader to RouteGuard).
    const logSpy = vi.spyOn(console, 'log');

    const { container } = renderGate();

    act(() => {
      vi.advanceTimersByTime(10);
    });
    const stateLog = logSpy.mock.calls.find((call) => call[0] === '[AppLoadingGate] Loading state:');
    expect(stateLog).toBeDefined();
    expect((stateLog as any[])[1].authLoading).toBe(true);
    expect(container).toBeTruthy();
  });

  it('test_finding_09_unauthenticated_cold_load_opens_promptly_without_timeout', () => {
    // The login page: auth has resolved to "not authenticated", there is no
    // essential data to ever fetch. The gate must not wait out the timeout.
    mocks.useAuth.mockReturnValue({ isLoading: false, isAuthenticated: false });
    mocks.useAppContext.mockReturnValue({
      isLoading: false,
      modules: new Set<string>(),
      permissions: [],
      refreshData: vi.fn().mockResolvedValue(undefined),
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    renderGate();

    // Advance well past the 5s timeout window; it must never have fired.
    act(() => {
      vi.advanceTimersByTime(6000);
    });

    expect(timeoutLoggedIn(warnSpy)).toBe(false);
    expect(timeoutLoggedIn(errorSpy)).toBe(false);
  });

  it('test_finding_09_authenticated_load_with_essential_data_opens_promptly_without_timeout', () => {
    mocks.useAuth.mockReturnValue({ isLoading: false, isAuthenticated: true });
    mocks.useAppContext.mockReturnValue({
      isLoading: false,
      modules: new Set<string>(['dashboard']),
      permissions: [{ section: 'dashboard', action: 'view' }],
      refreshData: vi.fn().mockResolvedValue(undefined),
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    renderGate();

    act(() => {
      vi.advanceTimersByTime(6000);
    });

    expect(timeoutLoggedIn(warnSpy)).toBe(false);
    expect(timeoutLoggedIn(errorSpy)).toBe(false);
  });

  it('test_finding_09_timeout_still_fires_as_an_error_when_data_never_arrives', () => {
    // Authenticated, but permissions/modules never show up - a genuine
    // failure upstream. The emergency path must still exist and must still
    // log via console.error (not console.warn).
    mocks.useAuth.mockReturnValue({ isLoading: false, isAuthenticated: true });
    mocks.useAppContext.mockReturnValue({
      isLoading: true,
      modules: new Set<string>(),
      permissions: [],
      refreshData: vi.fn().mockResolvedValue(undefined),
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    renderGate();

    act(() => {
      vi.advanceTimersByTime(6000);
    });

    expect(timeoutLoggedIn(errorSpy)).toBe(true);
    expect(timeoutLoggedIn(warnSpy)).toBe(false);
  });
});
