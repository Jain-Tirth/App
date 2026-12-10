/**
 * Phase 2 story 8b: the biodata screen - preview, download, saved choices, and the share link with its warning.
 * Real backend on 3101 and the test database. Viewport 360 x 780. Billing is off (launch mode) unless a test turns it on.
 */
import { expect, test } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { db, signIn } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const USER = 'http://localhost:5190';
let billingWas: unknown = false;

async function setBilling(on: boolean) {
  await db((c) => c.query(`insert into "AppSettings"(key,value) values('billing.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]));
}

test.beforeAll(async () => {
  billingWas = (await db((c) => c.query(`select value from "AppSettings" where key='billing.enabled'`))).rows[0]?.value ?? false;
  await setBilling(false);
});
test.afterAll(async () => setBilling(billingWas === true));

test.describe('biodata screen', () => {
  test('AC1 preview shows the PDF, download delivers a file, and the page has no serious accessibility issues', async ({ page }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/biodata`);
    await expect(page.getByRole('heading', { name: 'Your biodata' })).toBeVisible();
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByTestId('biodata-preview')).toBeVisible();
    await expect(page.getByTestId('biodata-preview')).toHaveAttribute('src', /^blob:/);

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download PDF' }).click()]);
    expect(download.suggestedFilename()).toBe('biodata.pdf');
    const path = await download.path();
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(path).subarray(0, 5).toString()).toBe('%PDF-');

    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
  });

  test('AC2 choices can be saved and come back on the next visit; contact starts switched off', async ({ page }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/biodata`);
    await expect(page.getByLabel(/Include my phone number/)).not.toBeChecked();
    await expect(page.getByRole('button', { name: 'Save my choices' })).toBeDisabled();
    await page.getByLabel('हिन्दी').check();
    await page.getByLabel(/Minimal/).check();
    await page.getByRole('button', { name: 'Save my choices' }).click();
    await expect(page.getByTestId('biodata-notice')).toContainText('saved');
    await page.reload();
    await expect(page.getByLabel('हिन्दी')).toBeChecked();
    await expect(page.getByLabel(/Minimal/)).toBeChecked();
  });

  test('AC3 a Prime-only design is explained in plain words when billing is on and the member is on the free plan', async ({ page }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/biodata`);
    await setBilling(true);
    await page.getByLabel(/Modern/).check();
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByTestId('biodata-error')).toContainText('Prime plan');
    await setBilling(false);
  });

  test('AC4 sharing warns first, then shows a link that opens without signing in', async ({ page, request }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/biodata`);
    await expect(page.getByTestId('biodata-share-warning')).toContainText('Anyone who has this link');
    await page.getByLabel(/Include my phone number/).check();
    await expect(page.getByTestId('biodata-share-warning')).toContainText('phone number and email are included');
    await page.getByRole('button', { name: 'Create a link' }).click();
    const url = await page.getByTestId('biodata-link').inputValue();
    expect(url).toMatch(/\/biodata\/shared\/.+\..+/);
    const opened = await request.get(url);
    expect(opened.status()).toBe(200);
    expect(opened.headers()['content-type']).toBe('application/pdf');
  });

  test('AC5 a member whose profile is not approved is sent to their next step, not shown the screen', async ({ page }) => {
    await signIn(page, await memberAt('submitted'));
    await page.goto(`${USER}/biodata`);
    await expect(page.getByRole('heading', { name: 'Your biodata' })).toHaveCount(0);
  });
});
