import type { FullConfig } from '@playwright/test';

/**
 * Wait for the deployed stack to be ready before any test runs.
 *
 * This exists because of an actual flake: the suite was started ~3s after
 * `docker compose up -d --build`, and one test failed while the backend was
 * still warming. The config sets `retries: 0` on purpose - a flaky result here
 * is a finding, not something to retry away - so the fix belongs at the cause.
 *
 * Readiness means both tiers answer: nginx serves the app shell, and the API
 * answers through nginx's proxy (which also proves the §11 routing is intact
 * before any assertion depends on it).
 */
async function waitFor(url: string, label: string, timeoutMs = 60_000, expectJson = false) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no attempt made';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        if (!expectJson) return;
        const type = res.headers.get('content-type') ?? '';
        if (type.includes('application/json')) return;
        lastError = `expected JSON from ${url}, got ${type}`;
      } else {
        lastError = `${url} -> HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = `${url} -> ${(err as Error).message}`;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `Stack not ready: ${label} did not come up within ${timeoutMs / 1000}s (last: ${lastError}).\n` +
      `Start it with: docker compose up -d --build`,
  );
}

export default async function globalSetup(config: FullConfig) {
  const base = config.projects[0]?.use?.baseURL ?? 'http://localhost:3000';
  await waitFor(base, 'frontend (nginx)');
  await waitFor(`${base}/api/v1/health`, 'backend API through the nginx proxy', 60_000, true);
}
