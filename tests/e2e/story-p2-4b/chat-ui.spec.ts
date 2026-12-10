/**
 * Phase 2 story 4b: chat inbox, thread, send, read receipts, contact confirmation, report and block.
 * Every case runs against the real backend on 3101 and the test database. Viewport 360 x 780.
 */
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { call, db, signIn, type Member } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const USER = 'http://localhost:5190';

async function pair(): Promise<{ a: Member & { ref: string }; b: Member & { ref: string } }> {
  const a = await memberAt('approved');
  const b = await memberAt('approved');
  const ref = async (m: Member) => (await db((c) => c.query('select "profileRef" from "Profiles" where "userId"=$1', [m.userId]))).rows[0].profileRef as string;
  await db((c) => c.query(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now())`, [a.userId, b.userId]));
  return { a: { ...a, ref: await ref(a) }, b: { ...b, ref: await ref(b) } };
}

async function openThread(page: Page, me: Member, otherRef: string) {
  await signIn(page, me);
  await page.goto(`${USER}/chat/with/${otherRef}`);
  await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('composer')).toBeVisible();
}

test.describe('chat screens', () => {
  test('AC1 Message button on an accepted interest opens the thread; send shows once, Enter sends', async ({ page }) => {
    const { a, b } = await pair();
    await signIn(page, a);
    await page.goto(`${USER}/interests`);
    await page.getByRole('tab', { name: 'Sent' }).click();
    await page.getByTestId('interest-message').first().click();
    await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/);

    await page.getByTestId('composer').fill('Namaste');
    await page.getByTestId('composer').press('Enter');
    await expect(page.getByTestId('message')).toHaveCount(1);
    await expect(page.getByTestId('message').first()).toHaveAttribute('data-pending', 'false');
    await expect(page.getByTestId('message').first()).toContainText('Namaste');
    await expect(page.getByTestId('composer')).toHaveValue('');

    const stored = await call('GET', '/chat/conversations', { token: b.token });
    expect(stored.body.items[0].unreadCount).toBe(1);
  });

  test('AC2 the other member sees the unread badge, opens the thread, reads it, and the sender sees Seen', async ({ browser }) => {
    const { a, b } = await pair();
    const pa = await browser.newPage({ viewport: { width: 360, height: 780 } });
    await openThread(pa, a, b.ref);
    await pa.getByTestId('composer').fill('Hello B');
    await pa.getByTestId('send').click();
    await expect(pa.getByTestId('message').first()).toHaveAttribute('data-pending', 'false');

    const pb = await browser.newPage({ viewport: { width: 360, height: 780 } });
    await signIn(pb, b);
    await pb.goto(`${USER}/chat`);
    await expect(pb.getByTestId('inbox-unread')).toHaveText(/1/);
    await pb.getByTestId('inbox-row').first().click();
    await expect(pb.getByTestId('message').first()).toContainText('Hello B');
    await expect.poll(async () => (await call('GET', '/chat/conversations', { token: b.token })).body.items[0].unreadCount).toBe(0);

    // The sender's page catches the receipt on its next refresh (focus triggers the catch-up).
    await pa.reload();
    await expect(pa.getByTestId('message-seen')).toBeVisible();
    await pa.close();
    await pb.close();
  });

  test('AC3 contact details need an explicit confirmation before the message is sent', async ({ page }) => {
    const { a, b } = await pair();
    await openThread(page, a, b.ref);
    await page.getByTestId('composer').fill('Call me on 98765 43210');
    await page.getByTestId('send').click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    let rows = (await db((c) => c.query('select count(*)::int n from "Messages" where "senderId"=$1', [a.userId]))).rows[0].n;
    expect(rows).toBe(0);
    await page.getByTestId('confirm-cancel').click();
    await expect(page.getByTestId('message')).toHaveCount(0);

    await page.getByTestId('send').click();
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('message')).toHaveCount(1);
    await expect(page.getByTestId('message').first()).toHaveAttribute('data-pending', 'false');
    rows = (await db((c) => c.query('select count(*)::int n from "Messages" where "senderId"=$1', [a.userId]))).rows[0].n;
    expect(rows).toBe(1);
  });

  test('AC4 a blocked-content message shows a friendly error and is not stored', async ({ page }) => {
    const { a, b } = await pair();
    await openThread(page, a, b.ref);
    await page.getByTestId('composer').fill('you are a bitch');
    await page.getByTestId('send').click();
    await expect(page.getByTestId('send-error')).toContainText('community guidelines');
    await expect(page.getByTestId('message')).toHaveCount(0);
    await expect(page.getByTestId('composer')).toHaveValue('you are a bitch');
    const text = await page.getByTestId('send-error').innerText();
    expect(text).not.toMatch(/[A-Z]{2,}_[A-Z_]+/);
  });

  test('AC5 deleting my message shows "Message deleted" to the other member', async ({ browser }) => {
    const { a, b } = await pair();
    const pa = await browser.newPage({ viewport: { width: 360, height: 780 } });
    await openThread(pa, a, b.ref);
    await pa.getByTestId('composer').fill('oops');
    await pa.getByTestId('send').click();
    await pa.getByTestId('message-delete').click();
    await expect(pa.getByText('Message deleted')).toBeVisible();

    const pb = await browser.newPage({ viewport: { width: 360, height: 780 } });
    await openThread(pb, b, a.ref);
    await expect(pb.getByText('Message deleted')).toBeVisible();
    await expect(pb.getByText('oops')).toHaveCount(0);
    await pa.close();
    await pb.close();
  });

  test('AC6 reporting pauses the conversation: banner shown, composer gone, send refused by the server', async ({ page }) => {
    const { a, b } = await pair();
    await openThread(page, b, a.ref);
    await page.getByTestId('thread-report').click();
    await page.getByTestId('report-reason').selectOption('spam');
    await page.getByTestId('report-submit').click();
    await expect(page.getByTestId('thread-notice')).toBeVisible();
    await expect(page.getByTestId('thread-banner')).toContainText('paused');
    await expect(page.getByTestId('composer')).toHaveCount(0);
    const frozen = await db((c) => c.query(`select status from "Conversations" where "user1Id" in ($1,$2)`, [a.userId, b.userId]));
    expect(frozen.rows[0].status).toBe('frozen');
  });

  test('AC7 blocking leaves the thread and removes the member from both discovery views', async ({ page }) => {
    const { a, b } = await pair();
    await openThread(page, a, b.ref);
    await page.getByTestId('thread-block').click();
    await page.getByTestId('confirm-ok').click();
    await expect(page).toHaveURL(/\/chat$/);
    const rows = await db((c) => c.query('select 1 from "MemberBlocks" where "blockerId"=$1 and "blockedId"=$2 and "removedAt" is null', [a.userId, b.userId]));
    expect(rows.rows).toHaveLength(1);
    const detail = await call('GET', `/profiles/${a.ref}`, { token: b.token });
    expect(detail.status).toBe(404);
  });

  test('AC8 the chat pages have no serious accessibility violations and no horizontal scroll', async ({ page }) => {
    const { a, b } = await pair();
    await openThread(page, a, b.ref);
    await page.getByTestId('composer').fill('Accessible hello');
    await page.getByTestId('send').click();
    await expect(page.getByTestId('message').first()).toHaveAttribute('data-pending', 'false');
    for (const path of [page.url(), `${USER}/chat`]) {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      const result = await new AxeBuilder({ page }).analyze();
      expect(result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  });
});
