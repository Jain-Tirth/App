/**
 * Phase 2 story 1b: notification centre (bell, list, mark read, deep links) and preferences screen.
 * Every case runs against the real backend on 3101 and the test database. Viewport 360 x 780.
 */
import { expect, test } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { call, db, signIn, type Member } from '../userweb/support';
import { memberAt } from '../story5b/support5b';


const USER = 'http://localhost:5190';

async function seedNotification(m: Member, o: { code: string; title: string; url: string }) {
  const id = randomUUID();
  await db((c) =>
    c.query(
      `insert into "Notifications"(id,"userId",code,"idempotencyKey",title,body,data,"inApp")
       values($1,$2,$3,$4,$5,'Seeded body',$6,true)`,
      [id, m.userId, o.code, `e2e:${id}`, o.title, JSON.stringify({ url: o.url })],
    ),
  );
  return id;
}

async function unreadCount(m: Member): Promise<number> {
  return (await call('GET', '/notifications/unread-count', { token: m.token })).body.count;
}

test.describe('notification centre', () => {
  test('AC1 bell shows the unread badge; choosing an item marks it read and follows the deep link', async ({ page }) => {
    const m = await memberAt('approved');
    await seedNotification(m, { code: 'interest.received', title: 'Seeded interest', url: '/app/interests?tab=received' });
    const before = await unreadCount(m);
    expect(before).toBeGreaterThanOrEqual(2);

    await signIn(page, m);
    await page.goto(`${USER}/app`);
    await expect(page.getByTestId('notification-unread')).toHaveText(String(before));

    await page.getByTestId('notification-bell').click();
    const item = page.getByTestId('notification-item').filter({ hasText: 'Seeded interest' });
    await expect(item).toHaveAttribute('data-read', 'false');
    // Opening the panel no longer marks everything read.
    expect(await unreadCount(m)).toBe(before);

    await item.click();
    await expect(page).toHaveURL(/\/interests\?tab=received$/);
    await expect(page.getByRole('tab', { name: 'Received' })).toHaveAttribute('aria-selected', 'true');
    expect(await unreadCount(m)).toBe(before - 1);
  });

  test('AC2 mark all as read clears the badge and every row', async ({ page }) => {
    const m = await memberAt('approved');
    await seedNotification(m, { code: 'match.mutual', title: 'Seeded match', url: '/app/interests?tab=accepted' });
    await signIn(page, m);
    await page.goto(`${USER}/notifications`);
    await expect(page.getByTestId('notifications-row').first()).toBeVisible();
    await page.getByTestId('notifications-mark-all').click();
    await expect(page.locator('[data-testid="notifications-row"][data-read="false"]')).toHaveCount(0);
    expect(await unreadCount(m)).toBe(0);
    await expect(page.getByTestId('notification-unread')).toHaveCount(0);
  });

  test('AC3 unknown or foreign deep links do not navigate', async ({ page }) => {
    const m = await memberAt('approved');
    await seedNotification(m, { code: 'system.broadcast', title: 'Foreign link', url: 'https://evil.example/app' });
    await signIn(page, m);
    await page.goto(`${USER}/notifications`);
    await page.getByTestId('notifications-row').filter({ hasText: 'Foreign link' }).click();
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(page.getByTestId('notifications-row').filter({ hasText: 'Foreign link' })).toHaveAttribute('data-read', 'true');
  });

  test('AC4 preferences: toggle a channel and quiet hours, saved and reloaded; mandatory codes are locked', async ({ page }) => {
    const m = await memberAt('approved');
    await signIn(page, m);
    await page.goto(`${USER}/notifications`);

    const email = page.getByTestId('pref-interest.received-email');
    await expect(email).toBeChecked();
    await expect(page.getByTestId('pref-payment.failed-email')).toBeDisabled();
    await expect(page.getByTestId('preferences-save')).toBeDisabled();

    await email.uncheck();
    await page.getByTestId('quiet-start').fill('21:30');
    const put = page.waitForRequest((r) => r.url().endsWith('/notifications/preferences') && r.method() === 'PUT');
    await page.getByTestId('preferences-save').click();
    const body = JSON.parse((await put).postData() ?? '{}');
    expect(body.preferences).toEqual([{ code: 'interest.received', channel: 'email', enabled: false }]);
    expect(body.quietHours.start).toBe('21:30');
    await expect(page.getByTestId('preferences-saved')).toBeVisible();

    const stored = (await call('GET', '/notifications/preferences', { token: m.token })).body;
    expect(stored.preferences).toContainEqual({ code: 'interest.received', channel: 'email', enabled: false, mandatory: false });
    expect(stored.quietHours.start.slice(0, 5)).toBe('21:30');

    await page.reload();
    await expect(page.getByTestId('pref-interest.received-email')).not.toBeChecked();
    await expect(page.getByTestId('quiet-start')).toHaveValue('21:30');
  });

  test('AC5 the notification page has no serious accessibility violations and no horizontal scroll', async ({ page }) => {
    const m = await memberAt('approved');
    await signIn(page, m);
    await page.goto(`${USER}/notifications`);
    await expect(page.getByTestId('preferences-table')).toBeVisible();
    const result = await new AxeBuilder({ page }).analyze();
    const serious = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => v.id)).toEqual([]);
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(fits).toBe(true);
  });
});
