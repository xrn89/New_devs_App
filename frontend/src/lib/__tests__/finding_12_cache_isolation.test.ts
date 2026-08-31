/**
 * §12 safety constraint (see IMPLEMENTATION_PLAN.md, "Why §12 and §13 do not
 * move the critical path"): fixing the tenant-claim bug switches on a
 * request cache that has never once executed in production. `cachedTenantId`
 * is memoised on the SecureAPIClient singleton. If it survived a logout
 * followed by a login as a different tenant in the same tab, every
 * subsequent cache key would still carry the previous tenant - reintroducing
 * the §1 cross-tenant cache leak, this time on the frontend.
 *
 * This file pins two things: the cache key design is tenant-scoped, and the
 * reset that makes that safe on a client switch (setAccessToken clearing
 * both `cachedTenantId` and the request cache on every token change) fires
 * in exactly the logout-then-login-as-a-different-tenant sequence that would
 * otherwise leak.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SecureAPI } from '../secureApi';

function base64url(obj: unknown): string {
    return btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeToken(payload: Record<string, unknown>): string {
    const header = base64url({ alg: 'none', typ: 'JWT' });
    const body = base64url(payload);
    return `${header}.${body}.signature`;
}

const TOKEN_A = makeToken({
    id: 'user-sunset',
    email: 'sunset@propertyflow.com',
    app_metadata: { role: 'user', tenant_id: 'tenant-a' },
    user_metadata: { name: 'Sunset Properties Manager' },
    aud: 'authenticated',
    exp: 1788265946,
});

const TOKEN_B = makeToken({
    id: 'user-ocean',
    email: 'ocean@propertyflow.com',
    app_metadata: { role: 'user', tenant_id: 'tenant-b' },
    user_metadata: { name: 'Ocean Rentals Manager' },
    aud: 'authenticated',
    exp: 1788265946,
});

const ENDPOINT = '/api/v1/dashboard/summary?property_id=prop-001';

describe('finding 12: cache isolation safety gate', () => {
    beforeEach(() => {
        (SecureAPI as any).emergencySecurityClear();
    });

    it('test_finding_12_cache_key_differs_by_tenant_on_the_same_endpoint', async () => {
        SecureAPI.setAccessToken(TOKEN_A);
        const tenantA = await (SecureAPI as any).getTenantId();
        const keyA = await (SecureAPI as any).generateCacheKey('GET', ENDPOINT, tenantA);

        SecureAPI.setAccessToken(TOKEN_B);
        const tenantB = await (SecureAPI as any).getTenantId();
        const keyB = await (SecureAPI as any).generateCacheKey('GET', ENDPOINT, tenantB);

        expect(keyA).not.toEqual(keyB);
    });

    it('test_finding_12_client_switch_resets_cachedTenantId_and_serves_no_cross_tenant_hit', async () => {
        // Client A logs in and a request populates the tenant-scoped cache,
        // exactly as SecureAPIClient.request() would after a real fetch.
        SecureAPI.setAccessToken(TOKEN_A);
        const tenantA = await (SecureAPI as any).getTenantId();
        expect(tenantA).toBe('tenant-a');

        const keyA = await (SecureAPI as any).generateCacheKey('GET', ENDPOINT, tenantA);
        (SecureAPI as any).requestCache.set(keyA, {
            data: { property_id: 'prop-001', total_revenue: '2250.000', tenant_id: 'tenant-a' },
            timestamp: Date.now(),
        });
        expect((SecureAPI as any).requestCache.size).toBe(1);

        // Client A logs out in the same tab.
        SecureAPI.setAccessToken(null);

        // The gate: both the memoised tenant and the cache itself must be
        // reset by logout, not just by an explicit clearCache() call.
        expect((SecureAPI as any).cachedTenantId).toBeNull();
        expect((SecureAPI as any).requestCache.size).toBe(0);

        // Client B logs in, in the same tab, and requests the same endpoint.
        SecureAPI.setAccessToken(TOKEN_B);
        const tenantB = await (SecureAPI as any).getTenantId();
        expect(tenantB).toBe('tenant-b');
        expect((SecureAPI as any).cachedTenantId).toBe('tenant-b');

        // Client B's key for the identical endpoint must differ from A's, and
        // must not resolve to A's cached entry under any key.
        const keyB = await (SecureAPI as any).generateCacheKey('GET', ENDPOINT, tenantB);
        expect(keyB).not.toBe(keyA);
        expect((SecureAPI as any).requestCache.has(keyA)).toBe(false);
        expect((SecureAPI as any).requestCache.get(keyB)).toBeUndefined();
    });
});
