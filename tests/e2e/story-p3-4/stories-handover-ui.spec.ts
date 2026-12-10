/**
 * Phase 3 stories 4 and 5: share a success story (partner consent, admin approval, public page) and hand a managed
 * profile over to the member. Real backend on 3101 and the test database. Viewport 360 x 780.
 */
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { adminToken, call, db, signIn } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const USER = 'http://localhost:5190';
const STORY = 'We matched here in spring, our families met in summer, and we married in November.';

async function noSeriousAxe(page: Page) {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
}

async function noSideScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll).toBeLessThanOrEqual(client);
}

async function profileRef(userId: string): Promise<string> {
  return (await db((c) => c.query(`select "profileRef" from "Profiles" where "userId"=$1`, [userId]))).rows[0].profileRef;
}

test('AC1 a member shares a story, the partner agrees in the app, an admin approves, and it appears on the public page', async ({ browser }) => {
  const bride = await memberAt('approved');
  const groom = await memberAt('approved');
  await db((c) => c.query(`insert into "Interests"("senderId","receiverId",status) values($1,$2,'accepted')`, [bride.userId, groom.userId]));
  const names = `Riya & Amit ${Date.now().toString().slice(-4)}`;

  const brideCtx = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const bp = await brideCtx.newPage();
  await signIn(bp, bride);
  await bp.goto(`${USER}/app`);
  await bp.getByRole('link', { name: 'Our story' }).click();
  await expect(bp.getByRole('heading', { name: 'Share your success story' })).toBeVisible();
  await bp.getByTestId('story-submit').click();
  await expect(bp.getByTestId('story-problem')).toContainText('profile ID');
  await bp.getByTestId('story-partner').fill(await profileRef(groom.userId));
  await bp.getByTestId('story-names').fill(names);
  await bp.getByTestId('story-text').fill(STORY);
  await bp.getByTestId('story-month').fill('2026-11');
  await bp.getByTestId('story-submit').click();
  await expect(bp.getByTestId('story-notice')).toContainText('asked your partner');
  await expect(bp.getByTestId('story-status').first()).toHaveText('Waiting for your partner to agree');
  await noSideScroll(bp);
  await noSeriousAxe(bp);

  const groomCtx = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const gp = await groomCtx.newPage();
  await signIn(gp, groom);
  await gp.goto(`${USER}/success-stories`);
  await expect(gp.getByTestId('story-status').first()).toHaveText('Waiting for you to agree');
  await gp.getByTestId('story-consent').click();
  await expect(gp.getByTestId('story-status').first()).toHaveText('Being reviewed by our team');

  const A = await adminToken();
  const queue = await call('GET', '/admin/success-stories?status=pendingReview', { token: A });
  const story = queue.body.items.find((s: { displayNames: string }) => s.displayNames === names);
  expect((await call('POST', `/admin/success-stories/${story.id}/approve`, { token: A })).status).toBe(200);

  const visitor = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const vp = await visitor.newPage();
  await vp.goto(`${USER}/stories`);
  await expect(vp.getByRole('heading', { name: 'Success stories', level: 1 })).toBeVisible();
  await expect(vp.getByTestId('stories-item').filter({ hasText: names })).toContainText('November 2026');
  await noSideScroll(vp);
  await noSeriousAxe(vp);

  // Either partner can take it down again.
  await gp.reload();
  gp.once('dialog', (d) => void d.accept());
  await gp.getByTestId('story-withdraw').first().click();
  await expect(gp.getByTestId('story-status').first()).toHaveText('Withdrawn');
  await vp.reload();
  await expect(vp.getByTestId('stories-item').filter({ hasText: names })).toHaveCount(0);
  await Promise.all([brideCtx.close(), groomCtx.close(), visitor.close()]);
});

test('AC2 a parent hands the profile over from Settings, and the member accepts with the emailed code', async ({ page, browser }) => {
  const m = await memberAt('approved');
  await db((c) => c.query(`update "Users" set "profileCreatedBy"='daughter' where id=$1`, [m.userId]));
  const suffix = Date.now().toString().slice(-8);
  const newEmail = `handover${suffix}@example.test`;
  await signIn(page, m);
  await page.goto(`${USER}/settings`);
  await expect(page.getByRole('heading', { name: 'Hand this profile over' })).toBeVisible();
  await page.getByTestId('ownership-email').fill(newEmail);
  await page.getByTestId('ownership-mobile').fill(`7${suffix}0`.slice(0, 10));
  await page.getByTestId('ownership-password').fill('wrong-pass');
  await page.getByTestId('ownership-start').click();
  await expect(page.getByTestId('ownership-error')).toContainText('current password is incorrect');
  await page.getByTestId('ownership-password').fill(m.password);
  await page.getByTestId('ownership-start').click();
  await expect(page.getByTestId('ownership-pending')).toContainText(newEmail);
  const code = (await page.getByTestId('ownership-dev-code').locator('strong').textContent()) as string;
  await noSideScroll(page);
  await noSeriousAxe(page);
  const transferId = (await db((c) => c.query(`select id from "OwnershipTransfers" where "userId"=$1 and status='pending'`, [m.userId]))).rows[0].id;

  const member = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const mp = await member.newPage();
  await mp.goto(`${USER}/handover?t=${transferId}`);
  await expect(mp.getByRole('heading', { name: 'Accept your profile' })).toBeVisible();
  await mp.getByTestId('handover-code').fill(code === '000000' ? '111111' : '000000');
  await mp.getByTestId('handover-password').fill('MyOwnPass9');
  await mp.getByTestId('handover-confirm').fill('MyOwnPass9');
  await mp.getByTestId('handover-submit').click();
  await expect(mp.getByTestId('handover-error')).toContainText('not valid');
  await mp.getByTestId('handover-code').fill(code);
  await mp.getByTestId('handover-submit').click();
  await expect(mp.getByTestId('handover-done')).toContainText(newEmail);
  await noSeriousAxe(mp);

  const login = await call('POST', '/auth/login', { body: { email: newEmail, password: 'MyOwnPass9' } });
  expect([200, 201]).toContain(login.status);
  const user = (await db((c) => c.query(`select "profileCreatedBy"::text pcb from "Users" where id=$1`, [m.userId]))).rows[0];
  expect(user.pcb).toBe('myself');
  await member.close();
});

test('AC3 story 10: with the switch on, a member signs in with a mobile code and verifies their email in Settings', async ({ page }) => {
  const m = await memberAt('approved');
  const flag = 'auth.mobileOtpLogin.enabled';
  const before = (await db((c) => c.query(`select value from "AppSettings" where key=$1`, [flag]))).rows[0]?.value ?? false;
  await db((c) => c.query(`delete from "LoginCodes" where "requestIp" in ('127.0.0.1', '::1', '::ffff:127.0.0.1')`));
  try {
    await page.goto(`${USER}/login`);
    await expect(page.getByTestId('login-submit')).toBeVisible();
    await expect(page.getByTestId('login-mobile-open')).toHaveCount(0);

    await db((c) => c.query(`update "AppSettings" set value='true'::jsonb where key=$1`, [flag]));
    await page.reload();
    await page.getByTestId('login-mobile-open').click();
    await page.getByTestId('login-mobile-number').fill(m.mobile);
    await page.getByTestId('login-mobile-send').click();
    const code = (await page.getByTestId('login-mobile-dev-code').locator('strong').textContent()) as string;
    await page.getByTestId('login-mobile-code').fill(code === '000000' ? '111111' : '000000');
    await page.getByTestId('login-mobile-verify').click();
    await expect(page.getByTestId('login-mobile-error')).toContainText('not valid');
    await noSeriousAxe(page);
    await page.getByTestId('login-mobile-code').fill(code);
    await page.getByTestId('login-mobile-verify').click();
    await expect(page).toHaveURL(/\/(app|recommendations)/);

    await db((c) => c.query(`update "Users" set "emailVerified"=false where id=$1`, [m.userId]));
    await page.goto(`${USER}/settings`);
    await page.getByTestId('email-verify-send').click();
    const emailCode = (await page.getByTestId('email-verify-dev-code').locator('strong').textContent()) as string;
    await page.getByTestId('email-verify-code').fill(emailCode);
    await page.getByTestId('email-verify-submit').click();
    await expect(page.getByTestId('email-verify-done')).toBeVisible();
    await noSideScroll(page);
    const verified = (await db((c) => c.query(`select "emailVerified" from "Users" where id=$1`, [m.userId]))).rows[0].emailVerified;
    expect(verified).toBe(true);
  } finally {
    await db((c) => c.query(`update "AppSettings" set value=$2::jsonb where key=$1`, [flag, JSON.stringify(before)]));
  }
});

test('AC4 story 8: with Elite on, the client and then the candidate accept an introduction and they are connected', async ({ browser }) => {
  const flag = 'elite.enabled';
  const before = (await db((c) => c.query(`select value from "AppSettings" where key=$1`, [flag]))).rows[0]?.value ?? false;
  const bride = await memberAt('approved');
  const groom = await memberAt('approved');
  await db((c) => c.query(`update "Users" set gender='female' where id=$1`, [bride.userId]));
  await db((c) => c.query(`update "Users" set gender='male' where id=$1`, [groom.userId]));
  const A = await adminToken();
  try {
    await db((c) => c.query(`update "AppSettings" set value='true'::jsonb where key=$1`, [flag]));
    expect((await call('POST', '/admin/elite/clients', { token: A, body: { profileRef: await profileRef(bride.userId) } })).status).toBe(201);
    const intro = await call('POST', `/admin/elite/clients/${bride.userId}/introductions`, {
      token: A,
      body: { candidateProfileRef: await profileRef(groom.userId), note: 'Both families value education and live close by.' },
    });
    expect(intro.status).toBe(201);

    const bctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const bp = await bctx.newPage();
    await signIn(bp, bride);
    await bp.goto(`${USER}/app`);
    await bp.getByTestId('app-elite-link').click();
    await expect(bp.getByTestId('elite-rm')).toBeVisible();
    await expect(bp.getByTestId('elite-intro-text')).toContainText('Would you like to be introduced');
    await noSideScroll(bp);
    await noSeriousAxe(bp);
    await bp.getByTestId('elite-intro-accept').click();
    await expect(bp.getByTestId('elite-intro-text')).toContainText('Waiting for');

    const gctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const gp = await gctx.newPage();
    await signIn(gp, groom);
    await gp.goto(`${USER}/elite`);
    await expect(gp.getByTestId('elite-rm')).toHaveCount(0);
    await gp.getByTestId('elite-intro-accept').click();
    await expect(gp.getByTestId('elite-intro-text')).toContainText('You are introduced');
    const connected = (await db((c) => c.query(`select count(*)::int n from "Interests" where status='accepted' and "senderId"=$1 and "receiverId"=$2`, [bride.userId, groom.userId]))).rows[0].n;
    expect(connected).toBe(1);
    await Promise.all([bctx.close(), gctx.close()]);
  } finally {
    await db((c) => c.query(`update "AppSettings" set value=$2::jsonb where key=$1`, [flag, JSON.stringify(before)]));
    await db((c) => c.query(`delete from "EliteClients" where "userId"=$1`, [bride.userId]));
  }
});
