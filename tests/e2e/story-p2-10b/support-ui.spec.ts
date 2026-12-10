/**
 * Phase 2 story 10b: the member's help screens, and what a member sees during maintenance or when the
 * app is too old. Real backend on 3101 and the test database. Viewport 360 x 780.
 */
import { expect, test } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { adminToken, call, db, signIn } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const USER = 'http://localhost:5190';
let minBefore: unknown;
let maintenanceBefore: unknown;

test.beforeAll(async () => {
  minBefore = (await db((c) => c.query(`select value from "AppSettings" where key='ops.minVersion'`))).rows[0]?.value;
  maintenanceBefore = (await db((c) => c.query(`select value from "AppSettings" where key='ops.maintenance'`))).rows[0]?.value;
});
test.afterAll(async () => {
  const admin = await adminToken();
  await call('PUT', '/admin/operations/maintenance', { token: admin, body: { enabled: false } });
  await call('PUT', '/admin/operations/min-version', { token: admin, body: { web: '0.0.0' } });
  void minBefore; void maintenanceBefore;
});

test.describe('help and operations screens', () => {
  test('AC1 a member asks, our team replies, the member answers and then closes the request', async ({ page }) => {
    const me = await memberAt('approved');
    await signIn(page, me);
    await page.goto(`${USER}/support`);
    await expect(page.getByTestId('support-empty')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();

    await page.getByLabel('What is it about?').selectOption('payment');
    await page.getByLabel('Subject').fill('Charged twice');
    await page.getByLabel('What happened?').fill('My card shows two charges for one plan.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page).toHaveURL(/\/support\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: 'Charged twice' })).toBeVisible();
    await expect(page.getByTestId('support-status')).toContainText('Waiting for our team');
    await expect(page.getByTestId('support-my-message')).toContainText('two charges');

    const id = page.url().split('/').pop()!;
    const admin = await adminToken();
    const reply = await call('POST', `/admin/operations/support/tickets/${id}/replies`, { token: admin, body: { message: 'Sorry about that. We refunded the second charge.' } });
    expect(reply.status).toBe(201);
    await page.reload();
    await expect(page.getByTestId('support-team-message')).toContainText('refunded the second charge');
    await expect(page.getByTestId('support-status')).toContainText('We replied. Waiting for you');

    await page.getByLabel('Your reply').fill('Thank you, I can see it.');
    await page.getByRole('button', { name: 'Send reply' }).click();
    await expect(page.getByTestId('support-my-message')).toHaveCount(2);
    await expect(page.getByTestId('support-status')).toContainText('Waiting for our team');

    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);

    await page.getByRole('button', { name: 'Close this request' }).click();
    await expect(page.getByTestId('support-status')).toContainText('Closed');
    await expect(page.getByLabel('Your reply')).toHaveCount(0);

    await page.goto(`${USER}/support`);
    await expect(page.getByTestId('support-row')).toHaveCount(1);
    await expect(page.getByTestId('support-row')).toContainText('Payment or plan · Closed');
  });

  test('AC2 during maintenance a member sees a calm explanation, and everything works again afterwards', async ({ page }) => {
    const me = await memberAt('approved');
    await signIn(page, me);
    const admin = await adminToken();
    expect((await call('PUT', '/admin/operations/maintenance', { token: admin, body: { enabled: true, message: 'Back soon.' } })).status).toBe(200);
    await page.goto(`${USER}/billing`);
    await expect(page.getByRole('alert').first()).toContainText('making improvements');
    expect((await call('PUT', '/admin/operations/maintenance', { token: admin, body: { enabled: false } })).status).toBe(200);
    await page.goto(`${USER}/billing`);
    await expect(page.getByTestId('billing-plan-title')).toBeVisible();
  });

  test('AC3 a build below the minimum version is told to update', async ({ page }) => {
    const me = await memberAt('approved');
    await signIn(page, me);
    const admin = await adminToken();
    expect((await call('PUT', '/admin/operations/min-version', { token: admin, body: { web: '99.0.0' } })).status).toBe(200);
    await page.goto(`${USER}/billing`);
    await expect(page.getByRole('alert').first()).toContainText('newer version');
    expect((await call('PUT', '/admin/operations/min-version', { token: admin, body: { web: '0.0.0' } })).status).toBe(200);
    await page.goto(`${USER}/billing`);
    await expect(page.getByTestId('billing-plan-title')).toBeVisible();
  });
});
