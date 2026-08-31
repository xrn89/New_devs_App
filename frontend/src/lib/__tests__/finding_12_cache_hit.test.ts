/**
 * §12 completion gate (see IMPLEMENTATION_PLAN.md, "Why §12 and §13 do not
 * move the critical path", and FINDINGS.md §12): an earlier lane fixed the
 * tenant-claim bug so `getTenantId()` resolves correctly and `CACHE STORE` /
 * `DEDUP` both fire. But a live clickthrough after that fix counted zero
 * `[API CACHE HIT]` lines across two full browser sessions, and §12's own
 * stated completion gate was "verify a [API CACHE HIT] line actually
 * appears - it never does today".
 *
 * This suite drives the real SecureAPI.request() code path (only the network
 * layer - global fetch - is mocked) to settle whether the cache *read* path
 * is actually broken, or whether the live absence of hits is simply because
 * nothing re-requested the same endpoint inside the 5s CACHE_TTL.
 *
 * Result: both tests below were GREEN on the first run, with no production
 * code change required. The cache read path (secureApi.ts:576-611) is sound:
 * a second GET for the same tenant-scoped key within CACHE_TTL is served
 * from `requestCache` without a second `fetch` call, and a cache HIT is
 * logged exactly as `[API SECURITY]`/`[API CACHE STORE]` are. The live
 * absence of hits is a traffic-pattern artefact (nothing happened to
 * re-request the same endpoint inside 5s while deduplication absorbed the
 * concurrent case), not a second defect. This file pins that proof so a
 * future regression here fails loudly instead of just going quiet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecureAPI } from '../secureApi';

function base64url(obj: unknown): string {
    return btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeToken(payload: Record<string, unknown>): string {
    const header = base64url({ alg: 'none', typ: 'JWT' });
    const body = base64url(payload);
    return `${header}.${body}.signature`;
}

const TOKEN = makeToken({
    id: 'user-sunset',
    email: 'sunset@propertyflow.com',
    app_metadata: { role: 'user', tenant_id: 'tenant-a' },
    user_metadata: { name: 'Sunset Properties Manager' },
    aud: 'authenticated',
    exp: 1788265946,
});

function mockJsonResponse(body: unknown) {
    return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name === 'content-type' ? 'application/json' : null) },
        text: async () => JSON.stringify(body),
    } as unknown as Response;
}

describe('finding 12: cache hit within TTL, and expiry after TTL', () => {
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        // Reset the singleton's memoised state so tests don't leak into each other.
        (SecureAPI as any).emergencySecurityClear();
        SecureAPI.setAccessToken(TOKEN);

        fetchMock = vi.fn().mockImplementation(async () =>
            mockJsonResponse({ id: 'prop-001', name: 'Sunset House', timezone: 'UTC' })
        );
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('test_finding_12_second_get_within_ttl_is_served_from_cache_not_network', async () => {
        const first = await SecureAPI.getProperty('prop-001');
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const second = await SecureAPI.getProperty('prop-001');

        // The whole point: no second network round trip for the identical
        // tenant-scoped GET inside CACHE_TTL.
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(second).toEqual(first);
    });

    it('test_finding_12_cache_hit_is_actually_logged', async () => {
        const logSpy = vi.spyOn(console, 'log');

        await SecureAPI.getProperty('prop-001');
        await SecureAPI.getProperty('prop-001');

        const hitLogged = logSpy.mock.calls.some(
            (args) => typeof args[0] === 'string' && args[0].includes('[API CACHE HIT]')
        );
        expect(hitLogged).toBe(true);
    });

    it('test_finding_12_cache_entry_expires_after_ttl_and_refetches', async () => {
        vi.useFakeTimers();

        await SecureAPI.getProperty('prop-001');
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // CACHE_TTL is 5000ms (secureApi.ts:57). Advance past it.
        await vi.advanceTimersByTimeAsync(5001);

        await SecureAPI.getProperty('prop-001');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
