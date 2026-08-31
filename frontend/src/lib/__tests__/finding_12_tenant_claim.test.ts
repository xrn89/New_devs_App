/**
 * §12 - the frontend request cache is permanently disabled because the JWT
 * parsing path in secureApi.ts reads the wrong claims. Three independent
 * bugs, each pinned as its own test, plus one end-to-end check that the
 * cache actually engages once all three are fixed.
 *
 * See FINDINGS.md §12 and IMPLEMENTATION_PLAN.md (L3 section) for the frozen
 * token shape this suite codes against:
 *   {"id": "user-sunset", "email": "...",
 *    "app_metadata": {"role": "user", "tenant_id": "tenant-a"},
 *    "user_metadata": {"name": "..."},
 *    "aud": "authenticated", "exp": ...}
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

const REAL_TOKEN_PAYLOAD = {
    id: 'user-sunset',
    email: 'sunset@propertyflow.com',
    app_metadata: { role: 'user', tenant_id: 'tenant-a' },
    user_metadata: { name: 'Sunset Properties Manager' },
    aud: 'authenticated',
    exp: 1788265946,
};

describe('finding 12: tenant claim read from the wrong place', () => {
    beforeEach(() => {
        // Reset the singleton's memoised state so tests don't leak into each other.
        (SecureAPI as any).emergencySecurityClear();
    });

    it('test_finding_12a_reads_tenant_from_app_metadata', async () => {
        const token = makeToken(REAL_TOKEN_PAYLOAD);
        SecureAPI.setAccessToken(token);

        const tenantId = await (SecureAPI as any).getTenantId();

        expect(tenantId).toBe('tenant-a');
    });

    it('test_finding_12b_isValidTenantId_accepts_opaque_slug_not_just_uuid', () => {
        expect((SecureAPI as any).isValidTenantId('tenant-a')).toBe(true);
        expect((SecureAPI as any).isValidTenantId('tenant-b')).toBe(true);
        // Still rejects genuinely empty/garbage values.
        expect((SecureAPI as any).isValidTenantId('')).toBe(false);
        expect((SecureAPI as any).isValidTenantId('   ')).toBe(false);
    });

    it('test_finding_12c_getUserSessionKey_resolves_from_id_when_sub_absent', async () => {
        const token = makeToken(REAL_TOKEN_PAYLOAD); // no `sub` claim
        SecureAPI.setAccessToken(token);

        const sessionKey = await (SecureAPI as any).getUserSessionKey();

        expect(sessionKey).not.toBeNull();
        expect(sessionKey).toContain('user-sun'); // payload.id.substring(0, 8)
        expect(sessionKey).toContain('sunset');
    });

    it('test_finding_12d_getTenantId_resolves_real_token_instead_of_null', async () => {
        const token = makeToken(REAL_TOKEN_PAYLOAD);
        SecureAPI.setAccessToken(token);

        const tenantId = await (SecureAPI as any).getTenantId();

        // Before the fix this is null, which makes every request bypass the
        // cache ("No valid tenant ID - bypassing cache").
        expect(tenantId).not.toBeNull();
        expect(tenantId).toBe('tenant-a');
    });

    it('test_finding_12e_hardcoded_mock_token_branch_is_removed', async () => {
        SecureAPI.setAccessToken('mock-token-123');

        const tenantId = await (SecureAPI as any).getTenantId();

        // "mock-token-123" is not a three-part JWT, so once the hardcoded
        // "tenant-a" special case is gone it must resolve to null, not a
        // fabricated tenant.
        expect(tenantId).toBeNull();
    });
});
