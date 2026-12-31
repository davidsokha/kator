import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * Browser regression harness (Gate 4). Chromium only, one worker: each test starts its own real
 * Kator server on E2E_SERVER_PORT and the shared Vite dev server reads that server's connection
 * from a fixed file, so tests run one at a time.
 *
 * Baselines are never written by a default run: `updateSnapshots: 'none'` makes a missing or
 * changed baseline fail. Candidates are written only by `pnpm --filter @kator/web
 * test:e2e:update-baselines`, and every baseline needs owner review (e2e/baselines.json).
 */
const RUN_DIR =
  process.env['KATOR_E2E_RUN_DIR'] ??
  path.join(os.tmpdir(), `kator-e2e-${String(process.getuid?.() ?? 'user')}`);
process.env['KATOR_E2E_RUN_DIR'] = RUN_DIR;
const WEB_PORT = Number(process.env['KATOR_E2E_WEB_PORT'] ?? '47174');
process.env['KATOR_E2E_WEB_PORT'] = String(WEB_PORT);
process.env['KATOR_E2E_SERVER_PORT'] ??= '47173';
// Automated runs must not send usage stats, and the first-run notice would cover the page.
process.env['KATOR_TELEMETRY_ENABLED'] = 'false';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  // Runs via playwright.production.config.ts against `pnpm build` output without the Vite dev server.
  testIgnore: '**/production-runtime.e2e.ts',
  outputDir: './e2e/.results',
  snapshotPathTemplate:
    '{testDir}/__screenshots__/{testFilePath}/{arg}-{projectName}-{platform}{ext}',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env['CI']),
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  updateSnapshots: 'none',
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      // Documented tolerance: anti-aliasing noise only. Any real layout change exceeds it.
      maxDiffPixelRatio: 0.002,
      threshold: 0.2,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    },
  },
  use: {
    baseURL: `http://127.0.0.1:${String(WEB_PORT)}`,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        deviceScaleFactor: 1,
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
  webServer: {
    command: `pnpm exec vite --port ${String(WEB_PORT)} --strictPort`,
    url: `http://127.0.0.1:${String(WEB_PORT)}/`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      KATOR_CONNECTION_FILE: path.join(RUN_DIR, 'connection.json'),
    },
  },
});
