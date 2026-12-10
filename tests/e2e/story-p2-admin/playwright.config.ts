import { defineConfig } from '@playwright/test';

/**
 * Phase 2 AdminPanel screens: operations, support queue, announcements, profile lists, security alerts, billing.
 * Run with: node tests/e2e/run-story-p2-admin-ui.mjs
 * Servers: real backend harness (admin-review-ui-server.mjs: dist/main.js, port 3101, test DB) and AdminPanel dev on 5184.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  outputDir: '../../../.loop/artifacts/playwright-results-p2-admin',
  use: { baseURL: 'http://localhost:5184', viewport: { width: 360, height: 780 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: [
    { command: 'node tests/e2e/admin-review-ui-server.mjs', url: 'http://127.0.0.1:3101/api/v1/consents/current', timeout: 120_000, reuseExistingServer: false, cwd: '../../..' },
    { command: 'npm --prefix AdminPanel run dev -- --port 5184 --strictPort', url: 'http://localhost:5184/login', timeout: 120_000, reuseExistingServer: false, cwd: '../../..', env: { VITE_BASE_URL: 'http://127.0.0.1:3101' } },
  ],
});
