/**
 * Phase 3 stories 6 and 7 (UserWeb): a call needs the other person to accept, either side can end it, and a live event
 * can be joined from the events page. The video service is the dev provider here, so the screens say "not connected".
 * Real backend on 3101 and the test database. Viewport 360 x 780.
 */
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { adminToken, call, db, signIn } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const USER = 'http://localhost:5190';

async function noSeriousAxe(page: Page) {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
}
async function noSideScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll).toBeLessThanOrEqual(client);
}
const setFlag = (key: string, value: boolean) => db((c) => c.query(`update "AppSettings" set value=$2::jsonb where key=$1`, [key, JSON.stringify(value)]));

test.beforeAll(async () => {
  await setFlag('video.calls.enabled', true);
  await setFlag('events.enabled', true);
});
test.afterAll(async () => {
  await setFlag('video.calls.enabled', false);
  await setFlag('events.enabled', false);
});

test('AC1 a call rings, the other person accepts, and either side can end it', async ({ browser }) => {
  const a = await memberAt('approved');
  const b = await memberAt('approved');
  await db((c) => c.query(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now())`, [a.userId, b.userId]));
  const bRef = (await db((c) => c.query(`select "profileRef" from "Profiles" where "userId"=$1`, [b.userId]))).rows[0].profileRef;
  const convo = await call('POST', '/chat/conversations', { token: a.token, body: { profileRef: bRef } });
  const conversationId = convo.body.id;

  const ctxA = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const ctxB = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();
  await signIn(pa, a);
  await signIn(pb, b);
  await pb.goto(`${USER}/app`);
  await pa.goto(`${USER}/chat/${conversationId}`);

  await pa.getByTestId('thread-call').click();
  await expect(pa.getByTestId('outgoing-call')).toBeVisible();
  // No auto-answer: B is asked, and nothing starts until B accepts.
  await expect(pb.getByTestId('incoming-call')).toBeVisible({ timeout: 15_000 });
  await expect(pa.getByTestId('room-overlay')).toHaveCount(0);
  await noSideScroll(pb);
  await noSeriousAxe(pb);
  await pb.getByTestId('call-accept').click();

  await expect(pb.getByTestId('room-overlay')).toBeVisible();
  await expect(pb.getByTestId('room-not-connected')).toBeVisible();
  await expect(pa.getByTestId('room-overlay')).toBeVisible({ timeout: 15_000 });
  await noSeriousAxe(pa);
  await pa.getByTestId('room-mic').click();
  await expect(pa.getByTestId('room-mic')).toContainText('Unmute');

  // A hangs up; B's screen closes by itself.
  await pa.getByTestId('room-end').click();
  await expect(pa.getByTestId('room-overlay')).toHaveCount(0);
  await expect(pb.getByTestId('room-overlay')).toHaveCount(0, { timeout: 15_000 });
  await expect(pb.getByTestId('call-notice')).toContainText('ended');
  const stored = (await db((c) => c.query(`select status,"endReason" from "VideoCalls" where "conversationId"=$1`, [conversationId]))).rows[0];
  expect(stored.status).toBe('ended');
  await Promise.all([ctxA.close(), ctxB.close()]);
});

test('AC2 declining a call tells the caller, and reporting during a call ends it and files a report', async ({ browser }) => {
  const a = await memberAt('approved');
  const b = await memberAt('approved');
  await db((c) => c.query(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now())`, [a.userId, b.userId]));
  const bRef = (await db((c) => c.query(`select "profileRef" from "Profiles" where "userId"=$1`, [b.userId]))).rows[0].profileRef;
  const conversationId = (await call('POST', '/chat/conversations', { token: a.token, body: { profileRef: bRef } })).body.id;
  const ctxA = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const ctxB = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();
  await signIn(pa, a);
  await signIn(pb, b);
  await pb.goto(`${USER}/app`);
  await pa.goto(`${USER}/chat/${conversationId}`);

  await pa.getByTestId('thread-call').click();
  await expect(pb.getByTestId('incoming-call')).toBeVisible({ timeout: 15_000 });
  await pb.getByTestId('call-decline').click();
  await expect(pa.getByTestId('call-notice')).toContainText('declined', { timeout: 15_000 });

  await pa.getByTestId('call-notice').getByRole('button', { name: 'Dismiss' }).click();
  await pa.getByTestId('thread-call').click();
  await expect(pb.getByTestId('incoming-call')).toBeVisible({ timeout: 15_000 });
  await pb.getByTestId('call-accept').click();
  await expect(pb.getByTestId('room-overlay')).toBeVisible();
  await pb.getByTestId('room-report').click();
  await expect(pb.getByTestId('call-report-dialog')).toBeVisible();
  await pb.getByTestId('call-report-submit').click();
  await expect(pb.getByTestId('room-overlay')).toHaveCount(0);
  await expect(pa.getByTestId('room-overlay')).toHaveCount(0, { timeout: 15_000 });
  const report = (await db((c) => c.query(`select priority, evidence from "Reports" where "reporterId"=$1`, [b.userId]))).rows[0];
  expect(report.priority).toBe('high');
  expect(report.evidence.call.mode).toBe('video');
  await Promise.all([ctxA.close(), ctxB.close()]);
});

test('AC3 a member registers for a live event, sees who is coming, and joins when it opens', async ({ page }) => {
  const m = await memberAt('approved');
  const other = await memberAt('approved');
  const A = await adminToken();
  const title = `Evening meetup ${Date.now().toString().slice(-5)}`;
  const created = await call('POST', '/admin/events', { token: A, body: { title, description: 'A friendly introduction.', startsAt: new Date(Date.now() + 5 * 60_000).toISOString(), capacity: 3 } });
  expect(created.status).toBe(201);
  await call('POST', `/events/${created.body.id}/register`, { token: other.token });

  await signIn(page, m);
  await page.goto(`${USER}/events`);
  const card = page.getByTestId('event-card').filter({ hasText: title });
  await expect(card).toContainText('1/3 registered');
  await noSideScroll(page);
  await noSeriousAxe(page);
  await card.getByTestId('event-register').click();
  await expect(card).toContainText('2/3 registered');
  await card.getByTestId('event-gallery').click();
  await expect(card.getByTestId('event-gallery-list').getByRole('listitem')).toHaveCount(1);
  await card.getByTestId('event-join').click();
  await expect(page.getByTestId('room-overlay')).toBeVisible();
  await expect(page.getByTestId('room-not-connected')).toBeVisible();
  await page.getByTestId('room-end').click();
  await card.getByTestId('event-register').click();
  await expect(card).toContainText('1/3 registered');
});
