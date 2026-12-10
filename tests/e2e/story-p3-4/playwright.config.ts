import { defineConfig } from '@playwright/test';

/**
 * Phase 3 stories 4 and 5 (success stories, profile handover; UserWeb).
 * Run with: node tests/e2e/run-story-p3-4-ui.mjs
 * Servers: real backend harness (admin-review-ui-server.mjs: dist/main.js, port 3101, test DB) and UserWeb dev on 5190.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  outputDir: '../../../.loop/artifacts/playwright-results-p3-4',
  use: { baseURL: 'http://localhost:5190', viewport: { width: 360, height: 780 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: [
    {
      command: 'node tests/e2e/admin-review-ui-server.mjs',
      url: 'http://127.0.0.1:3101/api/v1/consents/current',
      timeout: 120_000,
      reuseExistingServer: false,
      cwd: '../../..',
    },
    { command: 'npm --prefix UserWeb run dev -- --port 5190 --strictPort', url: 'http://localhost:5190/', timeout: 120_000, reuseExistingServer: false, cwd: '../../..', env: { VITE_BASE_URL: 'http://127.0.0.1:3101/api/v1' } },
  ],
});
