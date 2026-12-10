/**
 * Phase 3 story 1b: the horoscope screen (own details) and the horoscope panel on another member's profile.
 * Real backend on 3101 and the test database. Viewport 360 x 780. Billing is off (launch mode) unless a test turns it on.
 */
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { API, call, completeProfile, db, newMember, seedSubmittedKyc, signIn, type Member } from '../userweb/support';
import { decide, memberAt, submitViaApi } from '../story5b/support5b';

const USER = 'http://localhost:5190';
let billingWas: unknown = false;

async function setBilling(on: boolean) {
  await db((c) => c.query(`insert into "AppSettings"(key,value) values('billing.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]));
}

async function approvedWoman(): Promise<Member> {
  const m = await newMember({ gender: 'female' });
  await completeProfile(m, 'female');
  await seedSubmittedKyc(m.userId);
  await submitViaApi(m);
  await decide(m.userId, 'approve');
  return m;
}

async function refOf(userId: string): Promise<string> {
  return (await db((c) => c.query(`select "profileRef" from "Profiles" where "userId"=$1`, [userId]))).rows[0].profileRef;
}

async function saveViaApi(m: Member, body: Record<string, unknown>) {
  const r = await call('PUT', '/profiles/me/horoscope', { token: m.token, body });
  if (r.status !== 200) throw new Error(`save horoscope -> ${r.status} ${r.text.slice(0, 200)}`);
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
  await setBilling(false);
});
test.afterAll(async () => setBilling(billingWas === true));

test.describe('horoscope screen', () => {
  test('AC1 the member fills in their details, saves, and sees them again after a reload; no side scroll, no serious accessibility issues', async ({ page }) => {
    const me = await memberAt('approved');
    await signIn(page, me);
    await page.goto(`${USER}/horoscope`);
    await expect(page.getByRole('heading', { name: 'Your horoscope' })).toBeVisible();
    await expect(page.getByTestId('horoscope-birth-date')).not.toHaveText('');
    await noSideScroll(page);
    await noSeriousAxe(page);

    await page.getByTestId('horoscope-country').fill('India');
    await page.getByTestId('horoscope-state').fill('Gujarat');
    await page.getByTestId('horoscope-city').fill('Rajkot');
    await page.getByTestId('horoscope-accuracy').selectOption('exact');
    await page.getByTestId('horoscope-time').fill('06:45');
    await page.getByTestId('horoscope-nakshatra').selectOption('rohini');
    await expect(page.getByTestId('horoscope-rashi')).toHaveValue('vrishabha');
    await page.getByTestId('horoscope-match-must').check();
    await page.getByLabel('South Indian').check();
    await page.getByTestId('horoscope-save').click();
    await expect(page.getByTestId('horoscope-notice')).toHaveText('Horoscope details saved.');

    await page.reload();
    await expect(page.getByTestId('horoscope-city')).toHaveValue('Rajkot');
    await expect(page.getByTestId('horoscope-state')).toHaveValue('Gujarat');
    await expect(page.getByTestId('horoscope-time')).toHaveValue('06:45');
    await expect(page.getByTestId('horoscope-nakshatra')).toHaveValue('rohini');
    await expect(page.getByTestId('horoscope-rashi')).toHaveValue('vrishabha');
    await expect(page.getByTestId('horoscope-match-must')).toBeChecked();
    await expect(page.getByLabel('South Indian')).toBeChecked();
    await expect(page.getByTestId('horoscope-public')).not.toBeChecked();
  });

  test('AC2 a star limits the signs on offer; a star in one sign picks it for the member', async ({ page }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/horoscope`);
    await page.getByTestId('horoscope-nakshatra').selectOption('krittika');
    const values = await page.getByTestId('horoscope-rashi').locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    expect(values).toEqual(['', 'mesha', 'vrishabha']);

    await page.getByTestId('horoscope-nakshatra').selectOption('ashwini');
    await expect(page.getByTestId('horoscope-rashi')).toHaveValue('mesha');
  });

  test('AC3 "Not known" switches the time off; a sure time with no time blocks saving', async ({ page }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/horoscope`);
    await page.getByTestId('horoscope-accuracy').selectOption('exact');
    await expect(page.getByTestId('horoscope-time-missing')).toBeVisible();
    await expect(page.getByTestId('horoscope-save')).toBeDisabled();

    await page.getByTestId('horoscope-accuracy').selectOption('unknown');
    await expect(page.getByTestId('horoscope-time')).toBeDisabled();
    await expect(page.getByTestId('horoscope-time-missing')).toHaveCount(0);
    await page.getByTestId('horoscope-save').click();
    await expect(page.getByTestId('horoscope-notice')).toHaveText('Horoscope details saved.');
    await page.reload();
    await expect(page.getByTestId('horoscope-accuracy')).toHaveValue('unknown');
    await expect(page.getByTestId('horoscope-time')).toBeDisabled();
  });
});

test.describe('horoscope panel on a profile', () => {
  test('AC4 details with billing off, locked for a free member with billing on, open when the owner made them public', async ({ page }) => {
    const viewer = await memberAt('approved');
    const woman = await approvedWoman();
    await saveViaApi(woman, { birthCity: 'Surat', birthTime: '21:10', birthTimeAccuracy: 'approximate', nakshatra: 'hasta', rashi: 'kanya', matchMust: true });
    const ref = await refOf(woman.userId);
    await signIn(page, viewer);

    await page.goto(`${USER}/profile/${ref}`);
    const panel = page.getByTestId('profile-horoscope');
    await expect(panel.getByTestId('horoscope-details')).toContainText('Hasta');
    await expect(panel.getByTestId('horoscope-details')).toContainText('21:10 (approximate)');
    await expect(panel.getByTestId('horoscope-details')).toContainText('Surat');
    await expect(panel.getByTestId('horoscope-match-must-note')).toBeVisible();
    await noSideScroll(page);
    await noSeriousAxe(page);

    try {
      await setBilling(true);
      await page.reload();
      await expect(panel.getByTestId('horoscope-locked')).toContainText('Prime');
      await expect(panel.getByTestId('horoscope-details')).toHaveCount(0);
      await expect(panel.getByTestId('horoscope-match-must-note')).toBeVisible();

      await saveViaApi(woman, { birthCity: 'Surat', birthTime: '21:10', birthTimeAccuracy: 'approximate', nakshatra: 'hasta', rashi: 'kanya', matchMust: true, visibility: 'public' });
      await page.reload();
      await expect(panel.getByTestId('horoscope-details')).toContainText('Hasta');
    } finally {
      await setBilling(false);
    }
  });

  test('AC5 a member who entered nothing shows "Horoscope details incomplete"', async ({ page }) => {
    const viewer = await memberAt('approved');
    const woman = await approvedWoman();
    await signIn(page, viewer);
    await page.goto(`${USER}/profile/${await refOf(woman.userId)}`);
    await expect(page.getByTestId('profile-horoscope').getByTestId('horoscope-incomplete')).toHaveText('Horoscope details incomplete.');
  });
});

/** Puts a stored janampatri on the member's row, as a successful /complete would. */
async function storeJanampatri(userId: string, contentType = 'application/pdf') {
  await db((c) =>
    c.query(
      `update "ProfileHoroscope" ho set "janampatriKey"=$2, "janampatriContentType"=$3, "janampatriUploadedAt"=now(), source='uploaded',
              "janampatriPendingKey"=null, "janampatriPendingContentType"=null, "janampatriPendingSizeBytes"=null
         from "Profiles" p where p.id=ho."profileId" and p."userId"=$1`,
      [userId, `horoscope/${userId}/${randomUUID()}`, contentType],
    ),
  );
}

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(600, 7)]);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'PUT,GET,OPTIONS' };

test.describe('janampatri', () => {
  test('AC6 a file of the wrong kind is explained before anything is sent', async ({ page }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/horoscope`);
    let tickets = 0;
    page.on('request', (r) => {
      if (r.url().includes('/janampatri/uploads')) tickets += 1;
    });
    await page.getByTestId('janampatri-file').setInputFiles({ name: 'chart.webp', mimeType: 'image/webp', buffer: Buffer.alloc(50, 1) });
    await expect(page.getByTestId('janampatri-error')).toContainText('PDF, JPEG or PNG');
    await page.getByTestId('janampatri-file').setInputFiles({ name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 1) });
    await expect(page.getByTestId('janampatri-error')).toContainText('under 10 MB');
    expect(tickets).toBe(0);
    await expect(page.getByTestId('janampatri-none')).toBeVisible();
  });

  test('AC7 upload sends the file straight to storage, then view and remove work; no serious accessibility issues', async ({ page }) => {
    const me = await memberAt('approved');
    await signIn(page, me);
    await page.goto(`${USER}/horoscope`);
    await expect(page.getByTestId('janampatri-none')).toHaveText('No janampatri uploaded.');
    await noSeriousAxe(page);

    const puts: Array<{ type: string | undefined; size: number }> = [];
    await page.route(/fake-storage\.invalid/, async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      puts.push({ type: req.headers()['content-type'], size: req.postDataBuffer()?.length ?? 0 });
      return route.fulfill({ status: 200, headers: CORS, body: '' });
    });
    // MOCKED: the in-memory test store cannot receive bytes over HTTP, so /complete is stood in for by writing the row it
    // writes and answering with the real GET. The stored-bytes checks are covered in Backend/src/horoscope/janampatri.itest.ts.
    let checksum = '';
    await page.route('**/profiles/me/horoscope/janampatri/complete', async (route) => {
      checksum = (route.request().postDataJSON() as { checksum: string }).checksum;
      await storeJanampatri(me.userId);
      const real = await call('GET', '/profiles/me/horoscope', { token: me.token });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(real.body) });
    });

    await page.getByTestId('janampatri-file').setInputFiles({ name: 'chart.pdf', mimeType: 'application/pdf', buffer: PDF });
    await expect(page.getByTestId('janampatri-notice')).toHaveText('Janampatri uploaded.');
    await expect(page.getByTestId('janampatri-current')).toContainText('PDF uploaded on');
    expect(puts).toEqual([{ type: 'application/pdf', size: PDF.length }]);
    const { createHash } = await import('node:crypto');
    expect(checksum).toBe(createHash('sha256').update(PDF).digest('hex'));
    const pending = (await db((c) => c.query(`select count(*)::int n from "ProfileHoroscope" ho join "Profiles" p on p.id=ho."profileId" where p."userId"=$1 and "janampatriPendingKey" is not null`, [me.userId]))).rows[0].n;
    expect(pending).toBe(0);

    await page.getByTestId('janampatri-view').click();
    await expect(page.getByTestId('janampatri-open')).toHaveAttribute('href', /^https:\/\/fake-storage\.invalid\/horoscope%2F/);
    await expect(page.getByTestId('janampatri-open')).toHaveAttribute('rel', 'noopener noreferrer');
    await noSideScroll(page);
    await noSeriousAxe(page);

    await page.getByTestId('janampatri-remove').click();
    await expect(page.getByTestId('janampatri-notice')).toHaveText('Janampatri removed.');
    await expect(page.getByTestId('janampatri-none')).toBeVisible();
    await expect(page.getByTestId('janampatri-open')).toHaveCount(0);
    const left = (await db((c) => c.query(`select "janampatriKey" k from "ProfileHoroscope" ho join "Profiles" p on p.id=ho."profileId" where p."userId"=$1`, [me.userId]))).rows[0];
    expect(left.k).toBeNull();
  });

  test('AC8 a viewer opens the janampatri when the details are open, and sees no button when they are locked', async ({ page }) => {
    const viewer = await memberAt('approved');
    const woman = await approvedWoman();
    await saveViaApi(woman, { nakshatra: 'hasta', rashi: 'kanya' });
    await storeJanampatri(woman.userId, 'image/png');
    const ref = await refOf(woman.userId);
    await signIn(page, viewer);

    await page.goto(`${USER}/profile/${ref}`);
    const panel = page.getByTestId('profile-horoscope');
    await panel.getByTestId('horoscope-janampatri-view').click();
    await expect(panel.getByTestId('horoscope-janampatri-open')).toHaveAttribute('href', /^https:\/\/fake-storage\.invalid\/horoscope%2F/);
    await noSeriousAxe(page);

    try {
      await setBilling(true);
      await page.reload();
      await expect(panel.getByTestId('horoscope-locked')).toBeVisible();
      await expect(panel.getByTestId('horoscope-janampatri-view')).toHaveCount(0);
      const direct = await call('GET', `/profiles/${ref}/horoscope/janampatri`, { token: viewer.token });
      expect(direct.status).toBe(403);
    } finally {
      await setBilling(false);
    }
    expect(API).toContain('3101');
  });
});

async function setGunaMilan(on: boolean) {
  await db((c) => c.query(`insert into "AppSettings"(key,value) values('horoscope.gunaMilan.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]));
}

test.describe('pada and Guna Milan', () => {
  test('AC9 the pada list follows the chosen sign and is saved', async ({ page }) => {
    await signIn(page, await memberAt('approved'));
    await page.goto(`${USER}/horoscope`);
    await expect(page.getByTestId('horoscope-pada')).toBeDisabled();
    await page.getByTestId('horoscope-nakshatra').selectOption('krittika');
    await page.getByTestId('horoscope-rashi').selectOption('mesha');
    const options = () => page.getByTestId('horoscope-pada').locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    expect(await options()).toEqual(['', '1']);
    await page.getByTestId('horoscope-rashi').selectOption('vrishabha');
    expect(await options()).toEqual(['', '2', '3', '4']);
    await page.getByTestId('horoscope-pada').selectOption('3');
    await page.getByTestId('horoscope-save').click();
    await expect(page.getByTestId('horoscope-notice')).toHaveText('Horoscope details saved.');
    await page.reload();
    await expect(page.getByTestId('horoscope-pada')).toHaveValue('3');
  });

  test('AC10 Guna Milan: hidden while switched off; when on, the score, eight kootas and the disclaimer; no serious accessibility issues', async ({ page }) => {
    const viewer = await memberAt('approved');
    const woman = await approvedWoman();
    await saveViaApi(woman, { nakshatra: 'krittika', rashi: 'vrishabha', birthTime: '06:45', birthTimeAccuracy: 'exact' });
    await saveViaApi(viewer, { nakshatra: 'pushya', rashi: 'karka', birthTime: '10:00', birthTimeAccuracy: 'exact' });
    const ref = await refOf(woman.userId);
    const flagWas = (await db((c) => c.query(`select value from "AppSettings" where key='horoscope.gunaMilan.enabled'`))).rows[0]?.value ?? false;
    await signIn(page, viewer);
    try {
      await setGunaMilan(false);
      await page.goto(`${USER}/profile/${ref}`);
      await expect(page.getByTestId('profile-horoscope')).toBeVisible();
      await expect(page.getByTestId('guna-milan')).toHaveCount(0);

      await setGunaMilan(true);
      await page.reload();
      await expect(page.getByTestId('guna-milan-total')).toContainText('24 of 36');
      await expect(page.getByTestId('guna-milan-total')).toContainText('Good');
      await expect(page.getByTestId('guna-milan-disclaimer')).toContainText('traditional aid');
      await expect(page.getByTestId('guna-milan-kootas').locator('tbody tr')).toHaveCount(8);
      await noSideScroll(page);
      await noSeriousAxe(page);
    } finally {
      await setGunaMilan(flagWas === true);
    }
  });
});
