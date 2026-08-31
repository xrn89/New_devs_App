/**
 * Finding §11: the Profile page fails to load because getApiBase() returns
 * an empty string in the Docker build. Vitest loads frontend/.env, so
 * VITE_BACKEND_URL is ambiently set during tests - that is NOT the condition
 * we are pinning. The Docker build never sees .env (it is excluded by
 * frontend/.dockerignore), so we must explicitly stub the env to reproduce
 * that condition. See frontend/src/test/harness.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import { getApiBase, getApiUrl } from '../apiBase';

describe('finding 11: getApiBase() fallback chain', () => {
  it('(a) returns a usable absolute base when VITE_BACKEND_URL is unset/empty (Docker-build condition)', () => {
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.stubEnv('VITE_API_URL', '');

    const base = getApiBase();

    expect(base).not.toBe('');
    expect(base).toMatch(/^https?:\/\//);
  });

  it('(b) falls back to VITE_API_URL when only that is set', () => {
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.stubEnv('VITE_API_URL', 'http://api-url-fallback.test');

    expect(getApiBase()).toBe('http://api-url-fallback.test');
  });

  it('(c) prefers VITE_BACKEND_URL when both VITE_BACKEND_URL and VITE_API_URL are set', () => {
    vi.stubEnv('VITE_BACKEND_URL', 'http://backend-url.test');
    vi.stubEnv('VITE_API_URL', 'http://api-url.test');

    expect(getApiBase()).toBe('http://backend-url.test');
  });

  it('(d) getApiUrl() produces an absolute URL, never a relative one that would hit the frontend origin', () => {
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.stubEnv('VITE_API_URL', '');

    const url = getApiUrl('/api/v1/profile');

    // A relative URL (starting with the path itself) is exactly the bug:
    // it resolves against the frontend origin (e.g. http://localhost:3000)
    // instead of the backend, and nginx's SPA fallback then answers it with
    // index.html and a 200.
    expect(url).not.toBe('/api/v1/profile');
    expect(url).toMatch(/^https?:\/\/.+\/api\/v1\/profile$/);
  });
});
