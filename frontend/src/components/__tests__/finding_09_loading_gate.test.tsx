/**
 * §9 — cold load blocked for a flat 5 seconds.
 *
 * AppLoadingGate's `hasEssentialData` never became true because it is
 * downstream of §7 (the signIn post-login block that threw and never
 * populated permissions/modules), so every cold load waited out the full
 * 5s timeout. Once essential data arrives promptly, the timeout should
 * never fire; if it does fire, it is a real failure signal and must be
 * logged as an error, not a routine warning.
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

describe('finding 09 - AppLoadingGate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // `status` does not exist on the real AuthContextType (see
    // finding_09_gate_opens_without_timeout.test.tsx) - the gate now reads
    // `isLoading`/`isAuthenticated` directly, so the mock must supply those instead.
    mocks.useAuth.mockReturnValue({ isLoading: false, isAuthenticated: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('test_finding_09_essential_data_from_a_successful_login_opens_the_gate_without_waiting_out_the_timeout', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refreshData = vi.fn().mockResolvedValue(undefined);

    // Simulates the state right after a successful login: permissions are
    // already populated, matching what enrichUserWithTenant/setUser should
    // have produced synchronously off signIn (§7), not a moment later.
    mocks.useAppContext.mockReturnValue({
      isLoading: false,
      modules: new Set<string>(['dashboard']),
      permissions: [{ section: 'dashboard', action: 'view' }],
      refreshData,
    });

    renderGate();

    act(() => {
      vi.advanceTimersByTime(6000);
    });

    const timeoutLogged = [...warnSpy.mock.calls, ...errorSpy.mock.calls].some((call) =>
      String(call[0]).includes('Loading timeout after 5s')
    );
    expect(timeoutLogged).toBe(false);
  });

  it('test_finding_09_a_routine_timeout_is_reported_as_an_error_not_a_warning', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refreshData = vi.fn().mockResolvedValue(undefined);

    // No essential data ever arrives - the failure condition this gate must
    // treat as an error signal.
    mocks.useAppContext.mockReturnValue({
      isLoading: true,
      modules: new Set<string>(),
      permissions: [],
      refreshData,
    });

    renderGate();

    act(() => {
      vi.advanceTimersByTime(6000);
    });

    const errorLogged = errorSpy.mock.calls.some((call) =>
      String(call[0]).includes('Loading timeout after 5s')
    );
    const warnLogged = warnSpy.mock.calls.some((call) =>
      String(call[0]).includes('Loading timeout after 5s')
    );

    expect(errorLogged).toBe(true);
    expect(warnLogged).toBe(false);
  });
});
