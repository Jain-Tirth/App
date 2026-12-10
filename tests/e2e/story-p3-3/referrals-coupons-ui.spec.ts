/**
 * Phase 3 story 3: the invite screen, invite links on signup, and coupons at checkout (fake payment provider).
 * Real backend on 3101 and the test database. Viewport 360 x 780.
 */
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { db, signIn } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const USER = 'http://localhost:5190';
let priceWas = false;
let billingWas: unknown = false;
const coupons: string[] = [];

async function setBilling(on: boolean) {
  await db((c) => c.query(`insert into "AppSettings"(key,value) values('billing.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]));
}

async function noSeriousAxe(page: Page) {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
}

async function noSideScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll).toBeLessThanOrEqual(client);
}

test.beforeAll(async () => {
  billingWas = (await db((c) => c.query(`select value from "AppSettings" where key='billing.enabled'`))).rows[0]?.value ?? false;
  priceWas = (await db((c) => c.query(`select pp."isActive" from "PlanPrices" pp join "Plans" p on p.id=pp."planId" where p.code='prime' and pp."durationDays"=30`))).rows[0].isActive;
});

test.afterAll(async () => {
  await setBilling(billingWas === true);
  await db((c) => c.query(`update "PlanPrices" set "isActive"=$1 where "durationDays"=30 and "planId"=(select id from "Plans" where code='prime')`, [priceWas]));
  await db((c) => c.query(`update "Coupons" set "isActive"=false where code = any($1::text[])`, [coupons]));
});

test.describe('invites', () => {
  test('AC1 the invite screen shows a code, a link and the counts; no side scroll, no serious accessibility issues', async ({ page }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/app`);
    await page.getByRole('link', { name: 'Invite' }).click();
    await expect(page.getByRole('heading', { name: 'Invite friends and family' })).toBeVisible();
    await expect(page.getByTestId('invite-code')).toHaveText(/^[A-Z2-9]{8}$/);
    const code = await page.getByTestId('invite-code').textContent();
    await expect(page.getByTestId('invite-link')).toContainText(`/signup?ref=${code}`);
    await expect(page.getByTestId('invite-joined')).toHaveText('0');
    await noSideScroll(page);
    await noSeriousAxe(page);
  });

  test('AC2 opening an invite link counts the visit once', async ({ page, browser }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/invite`);
    const code = (await page.getByTestId('invite-code').textContent()) as string;
    const visits = async () =>
      (await db((c) => c.query(`select coalesce(sum(visits),0)::int n from "ReferralVisits" where code=$1`, [code]))).rows[0].n as number;
    expect(await visits()).toBe(0);

    const visitor = await browser.newPage();
    await visitor.goto(`${USER}/signup?ref=${code.toLowerCase()}`);
    await expect(visitor.getByRole('heading').first()).toBeVisible();
    await expect.poll(visits).toBe(1);
    await visitor.close();

    await page.reload();
    await expect(page.getByTestId('invite-visits')).toHaveText('1');
  });
});

test.describe('coupons at checkout', () => {
  test('AC3 a coupon shows the new price, the order is charged the discounted amount, and a bad code is explained', async ({ page }) => {
    await setBilling(true);
    await db((c) => c.query(`update "PlanPrices" set "isActive"=true where "durationDays"=30 and "planId"=(select id from "Plans" where code='prime')`));
    const code = `UI${Date.now().toString().slice(-8)}`;
    coupons.push(code);
    await db((c) => c.query(`insert into "Coupons"(code, kind, value) values($1,'percent',20)`, [code]));
    const price = (await db((c) => c.query(`select pp."amountMinor" from "PlanPrices" pp join "Plans" p on p.id=pp."planId" where p.code='prime' and pp."durationDays"=30`))).rows[0].amountMinor as number;
    const m = await memberAt('approved');
    await signIn(page, m);
    await page.goto(`${USER}/billing`);

    await page.getByTestId('billing-coupon').fill('NOT-A-REAL-CODE');
    await page.getByTestId('billing-coupon-apply').click();
    await expect(page.getByTestId('billing-coupon-error')).toContainText('not valid');

    await page.getByTestId('billing-coupon').fill(code.toLowerCase());
    await page.getByTestId('billing-coupon-apply').click();
    await expect(page.getByTestId('billing-coupon-applied')).toContainText(code);
    const expected = price - Math.floor((price * 20) / 100);
    await expect(page.getByTestId('billing-coupon-price-30')).toContainText(`₹${(expected / 100).toLocaleString('en-IN')}`);
    await noSideScroll(page);
    await noSeriousAxe(page);

    await page.getByTestId('billing-buy-30').click();
    await expect(page.getByTestId('billing-notice')).toContainText('Payment received');
    const order = (await db((c) => c.query(`select o."amountMinor", o."discountMinor", r.id is not null as redeemed from "PaymentOrders" o left join "CouponRedemptions" r on r."orderId"=o.id where o."userId"=$1 order by o."createdAt" desc limit 1`, [m.userId]))).rows[0];
    expect(order).toEqual({ amountMinor: expected, discountMinor: price - expected, redeemed: true });
  });
});
