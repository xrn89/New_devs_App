/**
 * Harness smoke test. Proves vitest, jsdom, the setup file and env stubbing
 * work. Findings coverage lives in its own files, one per finding.
 */
import { describe, expect, it, vi } from 'vitest';

describe('frontend test harness', () => {
  it('runs', () => {
    expect(true).toBe(true);
  });

  it('provides a jsdom document', () => {
    document.body.innerHTML = '<div id="app">ok</div>';
    expect(document.getElementById('app')?.textContent).toBe('ok');
  });

  it('provides storage that the setup file clears between tests', () => {
    localStorage.setItem('leak-check', '1');
    expect(localStorage.getItem('leak-check')).toBe('1');
  });

  it('does not leak storage from the previous test', () => {
    expect(localStorage.getItem('leak-check')).toBeNull();
  });

  it('can stub import.meta.env, which §11 and §12 tests depend on', () => {
    vi.stubEnv('VITE_BACKEND_URL', 'http://example.test');
    expect(import.meta.env.VITE_BACKEND_URL).toBe('http://example.test');
  });

  it('does not leak stubbed env from the previous test', () => {
    // NB: vitest loads frontend/.env, so the baseline is the .env value, not
    // undefined. This is exactly the difference §11 is about - the Docker build
    // never sees .env because .dockerignore excludes it. Any §11 test must stub
    // the variable explicitly (including stubbing it empty) rather than relying
    // on ambient state.
    expect(import.meta.env.VITE_BACKEND_URL).toBe('http://localhost:8000');
  });

  it('can stub an env var to empty, which is the §11 Docker-build condition', () => {
    vi.stubEnv('VITE_BACKEND_URL', '');
    expect(import.meta.env.VITE_BACKEND_URL).toBe('');
  });
});
