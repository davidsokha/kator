import { defineConfig, devices } from '@playwright/test';

/**
 * Production-served editor smoke test. Unlike playwright.config.ts, this launches the built
 * Kator server (serving apps/web/dist itself) per test and needs no Vite dev server, connection
 * file shim or screenshot baseline harness. Set KATOR_E2E_BROWSER_CHANNEL=chrome to use an
 * installed Chrome instead of Playwright's bundled Chromium.
 */
const channel = process.env['KATOR_E2E_BROWSER_CHANNEL']?.trim();
// Automated runs must not send usage stats, and the first-run notice would cover the page.
process.env['KATOR_TELEMETRY_ENABLED'] = 'false';
export default defineConfig({
  testDir: './e2e',
  testMatch: 'production-runtime.e2e.ts',
  outputDir: './e2e/.results-production',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env['CI']),
  retries: 0,
  timeout: 120_000,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    ...(channel ? { channel } : {}),
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
  },
});
