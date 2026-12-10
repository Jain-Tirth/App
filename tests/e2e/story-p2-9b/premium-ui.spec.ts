/**
 * Phase 2 story 9b: who viewed you, advanced search, saved searches.
 * Real backend on 3101 and the test database. Viewport 360 x 780. Billing is off (launch mode) unless a test turns it on.
 */
import { expect, test } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { call, completeProfile, db, newMember, seedSubmittedKyc, signIn, type Member } from '../userweb/support';
import { decide, memberAt, submitViaApi } from '../story5b/support5b';

const USER = 'http://localhost:5190';
let billingWas: unknown = false;

async function setBilling(on: boolean) {
  await db((c) => c.query(`insert into "AppSettings"(key,value) values('billing.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]));
}

/** An approved woman in her own city, so searches can find exactly her. */
async function approvedWoman(city: string): Promise<Member> {
  const m = await newMember({ gender: 'female' });
  await completeProfile(m, 'female');
  await seedSubmittedKyc(m.userId);
  await submitViaApi(m);
  await decide(m.userId, 'approve');
  await db((c) => c.query(`update "ProfileLocations" set city=$2 where "profileId"=(select id from "Profiles" where "userId"=$1)`, [m.userId, city]));
  return m;
}

async function refOf(userId: string): Promise<string> {
  return (await db((c) => c.query(`select "profileRef" from "Profiles" where "userId"=$1`, [userId]))).rows[0].profileRef;
}

test.beforeAll(async () => {
  billingWas = (await db((c) => c.query(`select value from "AppSettings" where key='billing.enabled'`))).rows[0]?.value ?? false;
  await setBilling(false);
});
test.afterAll(async () => setBilling(billingWas === true));

test.describe('premium discovery screens', () => {
  test('AC1 who viewed you: a count when billing is on, the people when it is off, and no serious accessibility issues', async ({ page }) => {
    const me = await memberAt('approved');
    const city = `Viewers${Date.now()}`;
    const w1 = await approvedWoman(city);
    const w2 = await approvedWoman(city);
    const meRef = await refOf(me.userId);
    for (const w of [w1, w2]) expect((await call('GET', `/profiles/${meRef}`, { token: w.token })).status).toBe(200);

    await setBilling(true);
    await signIn(page, me);
    await page.goto(`${USER}/discover/more`);
    await expect(page.getByTestId('viewers-locked')).toContainText('2 people viewed your profile');
    await expect(page.getByTestId('viewers-locked')).toContainText('Prime plan');
    await expect(page.getByTestId('saved-locked')).toBeVisible();
    await setBilling(false);

    await page.goto(`${USER}/discover/more`);
    await expect(page.getByTestId('viewers-list').getByTestId('profile-card')).toHaveCount(2);
    await expect(page.getByTestId('viewer-when').first()).toContainText('Viewed');
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
  });

  test('AC2 advanced search validates before sending, finds the right person, and explains the Prime gate', async ({ page }) => {
    const me = await memberAt('approved');
    const city = `Advanced${Date.now()}`;
    await approvedWoman(city);
    await signIn(page, me);
    await page.goto(`${USER}/discover/more`);

    await page.getByLabel('Age from').fill('40');
    await page.getByLabel('Age to').fill('30');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByTestId('premium-problems')).toContainText('Age from cannot be more than age to.');
    await expect(page.getByTestId('premium-results')).toHaveCount(0);

    await page.getByLabel('Age from').fill('20');
    await page.getByLabel('Age to').fill('40');
    await page.getByLabel('City').fill(city);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByTestId('premium-results').getByTestId('profile-card')).toHaveCount(1);

    await page.getByLabel('Education').fill('zzz-nothing-matches');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByTestId('premium-no-results')).toBeVisible();

    await setBilling(true);
    await page.getByLabel('Education').fill('');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByTestId('premium-error')).toContainText('Prime plan');
    await setBilling(false);
  });

  test('AC3 save a search, see it grow when a new person matches, view only the new ones, then delete it', async ({ page }) => {
    const me = await memberAt('approved');
    const city = `Saved${Date.now()}`;
    await approvedWoman(city);
    await signIn(page, me);
    await page.goto(`${USER}/discover/more`);
    await expect(page.getByTestId('saved-empty')).toBeVisible();

    await page.getByLabel('City').fill(city);
    await page.getByLabel('Age from').fill('20');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByTestId('premium-results').getByTestId('profile-card')).toHaveCount(1);
    await page.getByLabel('Save this search as').fill('My city');
    await page.getByRole('button', { name: 'Save search' }).click();
    await expect(page.getByTestId('premium-notice')).toContainText('Search saved');
    await expect(page.getByTestId('saved-row')).toHaveCount(1);
    await expect(page.getByTestId('saved-row')).toContainText('age 20+');
    await expect(page.getByTestId('saved-new')).toContainText('Nothing new');

    await page.getByLabel('Save this search as').fill('my CITY');
    await page.getByRole('button', { name: 'Save search' }).click();
    await expect(page.getByTestId('premium-error')).toContainText('already have a saved search');

    await approvedWoman(city);
    await page.reload();
    await expect(page.getByTestId('saved-new')).toContainText('1 new since you last looked');
    await page.getByRole('button', { name: 'Show only new' }).click();
    await expect(page.getByTestId('premium-results').getByTestId('profile-card')).toHaveCount(1);
    await expect(page.getByTestId('saved-new')).toContainText('Nothing new');

    await page.getByRole('button', { name: 'Delete saved search My city' }).click();
    await expect(page.getByTestId('saved-empty')).toBeVisible();
  });
});
