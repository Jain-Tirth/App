/**
 * Phase 2 story 7b: plan, checkout (fake provider), invoice and cancellation screens.
 * Real backend on 3101 and the test database. Viewport 360 x 780. Billing is switched on for the
 * paid-flow tests and restored afterwards.
 */
import { expect, test } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { db, signIn } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const USER = 'http://localhost:5190';
let priceWas = false;
let billingWas: unknown = false;

async function setBilling(on: boolean) {
  await db((c) => c.query(`insert into "AppSettings"(key,value) values('billing.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]));
}

test.beforeAll(async () => {
  billingWas = (await db((c) => c.query(`select value from "AppSettings" where key='billing.enabled'`))).rows[0]?.value ?? false;
  priceWas = (await db((c) => c.query(`select pp."isActive" from "PlanPrices" pp join "Plans" p on p.id=pp."planId" where p.code='prime' and pp."durationDays"=30`))).rows[0].isActive;
});

test.afterAll(async () => {
  await setBilling(billingWas === true);
  await db((c) => c.query(`update "PlanPrices" set "isActive"=$1 where "durationDays"=30 and "planId"=(select id from "Plans" where code='prime')`, [priceWas]));
});

test.describe('billing screens', () => {
  test('AC1 while billing is off the plan page says everything is free and offers nothing to buy', async ({ page }) => {
    await setBilling(false);
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/billing`);
    await expect(page.getByTestId('billing-plan-title')).toContainText('Free');
    await expect(page.getByTestId('billing-plan-detail')).toContainText('free while we launch');
    await expect(page.getByTestId('billing-launch-note')).toBeVisible();
    await expect(page.getByTestId('billing-buy-30')).toHaveCount(0);
    await expect(page.getByTestId('billing-no-invoices')).toBeVisible();
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
  });

  test('AC2 buy a plan, see it active with an invoice, read the invoice, then stop renewing', async ({ page }) => {
    await setBilling(true);
    await db((c) => c.query(`update "PlanPrices" set "isActive"=true where "durationDays"=30 and "planId"=(select id from "Plans" where code='prime')`));
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/billing`);

    await page.getByTestId('billing-gstin').fill('123');
    await expect(page.getByRole('alert').filter({ hasText: '15 letters and digits' })).toBeVisible();
    await page.getByTestId('billing-gstin').fill('');
    await expect(page.getByTestId('billing-buy-30')).toBeVisible();
    await page.getByTestId('billing-buy-30').click();

    await expect(page.getByTestId('billing-notice')).toContainText('Payment received');
    await expect(page.getByTestId('billing-plan-title')).toContainText('Prime');
    await expect(page.getByTestId('billing-plan-detail')).toContainText(/Active until .* \(30 days left\)/);
    await expect(page.getByTestId('billing-invoice-row')).toHaveCount(1);

    await page.getByTestId('billing-invoice-row').click();
    await expect(page).toHaveURL(/\/billing\/invoices\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('invoice-number')).toHaveText(/^INV\/20\d\d-\d\d\/\d{6}$/);
    await expect(page.getByTestId('invoice-total')).toHaveText('₹499.00');
    await expect(page.getByTestId('invoice-tax')).toHaveText('₹76.12');
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);

    await page.goBack();
    await page.getByTestId('billing-cancel').click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('billing-notice')).toContainText('keep your features until');
    await expect(page.getByTestId('billing-plan-detail')).toContainText('Not renewing');
    await expect(page.getByTestId('billing-cancel')).toHaveCount(0);
  });

  test('AC3 a server failure shows a friendly sentence, never raw text', async ({ page }) => {
    await setBilling(true);
    await signIn(page, await memberAt('approved'));
    await page.route('**/billing/orders', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'PAYMENTS_UNAVAILABLE', message: 'raw', details: null, requestId: 'r' }) }));
    await db((c) => c.query(`update "PlanPrices" set "isActive"=true where "durationDays"=30 and "planId"=(select id from "Plans" where code='prime')`));
    await page.goto(`${USER}/billing`);
    await page.getByTestId('billing-buy-30').click();
    await expect(page.getByTestId('billing-error-text')).toContainText('Payments are not available right now');
    await expect(page.getByTestId('billing-error')).not.toContainText('PAYMENTS_UNAVAILABLE');
    await expect(page.getByTestId('billing-error')).not.toContainText('503');
  });
});
