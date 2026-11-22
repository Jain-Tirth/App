import { defineConfig } from '@playwright/test';

/**
 * Story 11b (forgot and reset password screens, UserWeb and AdminPanel).
 * Run with: node tests/e2e/run-story11b-ui.mjs   (uses AdminPanel's @playwright/test and @axe-core/playwright)
 * Servers: real backend harness (admin-review-ui-server.mjs: dist/main.js, port 3101, test DB, NODE_ENV=development so the
 * 202 carries `resetCode` for an existing account), UserWeb dev 5190, AdminPanel dev 5183, both pointed at the test API.
 * The per-IP reset limit (20/hour by default) is raised for this run only: every browser request comes from 127.0.0.1.
 * The per-email limit (5/hour) stays at its default and is exercised by AC5.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  outputDir: '../../../.loop/artifacts/playwright-results-11b',
  use: { baseURL: 'http://localhost:5190', viewport: { width: 360, height: 780 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: [
    {
      command: 'node tests/e2e/admin-review-ui-server.mjs',
      url: 'http://127.0.0.1:3101/api/v1/consents/current',
      timeout: 120_000,
      reuseExistingServer: false,
      cwd: '../../..',
      env: { PASSWORD_RESET_REQUESTS_PER_IP_PER_HOUR: '100000' },
    },
    { command: 'npm --prefix UserWeb run dev -- --port 5190 --strictPort', url: 'http://localhost:5190/', timeout: 120_000, reuseExistingServer: false, cwd: '../../..', env: { VITE_BASE_URL: 'http://127.0.0.1:3101/api/v1' } },
    { command: 'npm --prefix AdminPanel run dev -- --port 5183 --strictPort', url: 'http://localhost:5183/login', timeout: 120_000, reuseExistingServer: false, cwd: '../../..', env: { VITE_BASE_URL: 'http://127.0.0.1:3101' } },
  ],
});
