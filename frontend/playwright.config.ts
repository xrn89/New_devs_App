import { defineConfig, devices } from '@playwright/test';

/**
 * Browser-level end-to-end tests.
 *
 * Deliberately narrow. These cover only what a real browser can observe and the
 * other two suites cannot:
 *
 *   - vitest (src/**) runs in jsdom with `fetch` mocked. It never loads the
 *     built bundle, never runs the real router, and cannot see a console error.
 *   - pytest e2e (backend/tests/e2e) drives nginx and the API over HTTP. It
 *     never executes the application's JavaScript.
 *
 * Both of those passed while §9 and §15 were live defects, which is the reason
 * this suite exists. Anything already asserted there is NOT repeated here.
 *
 * Runs against the DEPLOYED stack, so a stale image fails:
 *   docker compose up -d --build
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false, // one shared backend, one shared Redis - keep it serial
  workers: 1,
  retries: 0, // a flaky result here is a finding, not something to paper over
  reporter: [['list']],
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
