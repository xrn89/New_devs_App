import { test as base, expect, type ConsoleMessage, type Page } from '@playwright/test';

/** Credentials from ASSIGNMENT.md. */
export const CLIENT_A = { email: 'sunset@propertyflow.com', password: 'client_a_2024' };
export const CLIENT_B = { email: 'ocean@propertyflow.com', password: 'client_b_2024' };

/** Ground truth from database/seed.sql, mirroring backend/tests/conftest.py. */
export const OWNED_NAMES = {
  a: ['Beach House Alpha', 'City Apartment Downtown', 'Country Villa Estate'],
  b: ['Mountain Lodge Beta', 'Lakeside Cottage', 'Urban Loft Modern'],
};

/** The pre-fix mock values. Seeing any of these means §4 has regressed. */
export const FORBIDDEN_MOCK_RENDERS = ['1,000.00', '4,975.50', '6,100.50', '1,776.50', '3,256.00'];

export const AUTH_STORAGE_KEY = 'base360-auth-token';

/**
 * Console errors are the point of this suite, so collect them per test rather
 * than leaving them to be noticed by a human reading a log.
 */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('console', (msg: ConsoleMessage) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(`UNCAUGHT: ${err.message}`));
    await use(errors);
  },
});

export { expect };

export async function login(page: Page, creds: { email: string; password: string }) {
  await page.goto('/login');
  await page.locator("input[type='email']").fill(creds.email);
  await page.locator("input[type='password']").fill(creds.password);
  await page.locator("button:has-text('Sign in')").click();
  await page.waitForURL('**/dashboard');
}

/**
 * The revenue figure as rendered, e.g. "$2,250.00".
 *
 * Waits for the panel first. Reading `body.innerText` while RevenueSummary is
 * still in its loading skeleton returns '', which would make an assertion fail
 * for a reason that has nothing to do with the value being asserted.
 */
export async function propertyOptions(page: Page, expectedCount: number): Promise<string[]> {
  // `allInnerTexts()` takes a snapshot and does NOT auto-wait, so calling it
  // before GET /api/v1/properties resolves returns an empty array and fails the
  // assertion for the wrong reason. Waiting on the count first is what makes
  // these tests deterministic; without it they flake roughly one run in three.
  await expect(page.locator('select option')).toHaveCount(expectedCount);
  return page.locator('select option').allInnerTexts();
}

export async function renderedRevenue(page: Page): Promise<string> {
  await page.getByText(/TOTAL REVENUE/i).waitFor({ state: 'visible' });
  const body = await page.locator('body').innerText();
  const m = body.match(/TOTAL REVENUE\s*\n?\s*([^\n]+)/i);
  return m ? m[1].trim() : '';
}
