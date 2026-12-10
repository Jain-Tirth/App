/**
 * Phase 2 story 5: live chat in the browser. Two members, two pages, real backend and a real socket.
 * Messages must arrive faster than the 4 s polling cadence, typing and presence show, and the thread
 * still works (via polling) when the socket is blocked.
 */
import { expect, test, type Page } from '@playwright/test';
import { db, signIn, type Member } from '../userweb/support';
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

test.describe('live chat', () => {
  test('AC1 a message appears on the other page within 2 s, with typing and online shown', async ({ browser }) => {
    const { a, b } = await pair();
    const pa = await browser.newPage({ viewport: { width: 360, height: 780 } });
    const pb = await browser.newPage({ viewport: { width: 360, height: 780 } });
    await openThread(pa, a, b.ref);
    await openThread(pb, b, a.ref);

    await expect(pa.getByTestId('thread-online')).toBeVisible();
    await expect(pb.getByTestId('thread-online')).toBeVisible();

    await pa.getByTestId('composer').pressSequentially('Hel');
    await expect(pb.getByTestId('thread-typing')).toBeVisible();

    await pa.getByTestId('composer').fill('Hello live');
    await pa.getByTestId('send').click();
    await expect(pb.getByTestId('message').first()).toContainText('Hello live', { timeout: 2_000 });
    await expect(pb.getByTestId('message')).toHaveCount(1);
    await expect(pb.getByTestId('thread-typing')).toHaveCount(0);

    await pb.getByTestId('composer').fill('Seen it');
    await pb.getByTestId('send').click();
    await expect(pa.getByTestId('message')).toHaveCount(2, { timeout: 2_000 });
    // B opened the thread with A's message on screen, so A's message is marked read live.
    await expect(pa.getByTestId('message-seen')).toBeVisible({ timeout: 5_000 });

    await pb.close();
    await expect(pa.getByTestId('thread-online')).toHaveCount(0, { timeout: 5_000 });
    await pa.close();
  });

  test('AC2 with the socket blocked the thread still updates by polling', async ({ browser }) => {
    const { a, b } = await pair();
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
    await ctx.routeWebSocket(/socket\.io/, (ws) => ws.close());
    const pb = await ctx.newPage();
    await openThread(pb, b, a.ref);

    const pa = await browser.newPage({ viewport: { width: 360, height: 780 } });
    await openThread(pa, a, b.ref);
    await pa.getByTestId('composer').fill('Still arrives');
    await pa.getByTestId('send').click();

    await expect(pb.getByTestId('message').first()).toContainText('Still arrives', { timeout: 10_000 });
    await expect(pb.getByTestId('thread-online')).toHaveCount(0);
    await pa.close();
    await ctx.close();
  });
});
