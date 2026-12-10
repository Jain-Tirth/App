/**
 * Phase 2 AdminPanel screens against the real backend (3101, test database), at 360 x 780.
 * Each test drives one screen and checks the effect where a member would see it (API as the member).
 * State the screens change (maintenance, billing config, flags, taxonomy) is put back afterwards.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { adminToken, call, db } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const ADMIN = 'http://localhost:5184';
const SEED = path.resolve(__dirname, '..', '..', '..', '.loop', 'artifacts', 'ui-seed.json');
const RUN = Date.now().toString(36);

async function signIn(page: Page) {
  const seed = JSON.parse(readFileSync(SEED, 'utf8'));
  await page.goto(`${ADMIN}/login`);
  await page.getByPlaceholder('admin@dhobimatrimony.com').fill(seed.email);
  await page.getByPlaceholder('••••••••').fill(seed.password);
  await page.getByRole('button', { name: 'Sign In to Console' }).click();
  await page.waitForURL((u) => u.pathname === '/');
}

async function checkPage(page: Page, only?: string) {
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']);
  const scan = await (only ? builder.include(only) : builder).analyze();
  expect(scan.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test.afterAll(async () => {
  const admin = await adminToken();
  await call('PUT', '/admin/operations/maintenance', { token: admin, body: { enabled: false } });
});

test('AC0 sign in: a wrong password gets a plain sentence; the page is accessible', async ({ page }) => {
  const seed = JSON.parse(readFileSync(SEED, 'utf8'));
  await page.goto(`${ADMIN}/login`);
  await checkPage(page);
  await page.getByLabel('Email').fill(seed.email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign In to Console' }).click();
  await expect(page.getByTestId('login-error')).toHaveText('The email or password is not right.');
  expect(await page.locator('body').innerText()).not.toMatch(/statusCode|Unauthorized|\{/);
});

test('AC1 dashboard links to every phase 2 tool', async ({ page }) => {
  await signIn(page);
  await checkPage(page);
  const nav = page.getByRole('navigation', { name: 'Admin tools' });
  for (const label of ['Support', 'Security alerts', 'Operations', 'Announcements', 'Profile lists', 'Billing']) {
    await expect(nav.getByRole('button', { name: label, exact: true })).toBeVisible();
  }
  await nav.getByRole('button', { name: 'Operations', exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  await expect(page.getByRole('heading', { name: 'Operations' })).toBeVisible();
});

test('AC2 support: the team replies from the queue and the member sees it', async ({ page }) => {
  const member = await memberAt('approved');
  const subject = `Refund question ${RUN}`;
  const created = await call('POST', '/support/tickets', { token: member.token, body: { category: 'payment', subject, message: 'I was charged twice for one plan.' } });
  expect(created.status).toBe(201);

  await signIn(page);
  await page.goto(`${ADMIN}/support`);
  await page.getByRole('link', { name: subject }).click();
  await expect(page.getByRole('heading', { name: subject })).toBeVisible();
  await expect(page.getByTestId('ticket-message')).toHaveCount(1);
  await checkPage(page);

  await expect(page.getByTestId('ticket-reply-send')).toBeDisabled();
  await page.getByLabel('Reply').fill('We have refunded the second charge.');
  await page.getByTestId('ticket-reply-send').click();
  await expect(page.getByTestId('support-ticket-notice')).toHaveText('Reply sent. The member is notified.');
  await expect(page.getByTestId('ticket-message')).toHaveCount(2);
  await expect(page.getByTestId('ticket-status')).toHaveValue('pending');

  await page.getByTestId('ticket-status').selectOption('resolved');
  await expect(page.getByTestId('support-ticket-notice')).toHaveText('Ticket marked resolved.');

  const seen = await call('GET', `/support/tickets/${created.body.id}`, { token: member.token });
  expect(seen.body.status).toBe('resolved');
  expect(seen.body.messages.map((m: { body: string }) => m.body)).toContain('We have refunded the second charge.');
});

test('AC3 operations: maintenance needs confirming, stops members, and leaves the panel working; flags add, switch and go', async ({ page }) => {
  const member = await memberAt('approved');
  await signIn(page);
  await page.goto(`${ADMIN}/operations`);
  await expect(page.getByTestId('ops-maintenance-state')).toHaveText('Off.');
  await checkPage(page);

  await page.getByLabel('Message members see').fill('Upgrading the database. Back soon.');
  await page.getByTestId('ops-maintenance-toggle').click();
  const dialog = page.getByTestId('ops-maintenance-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('ops-maintenance-dialog-cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('ops-maintenance-toggle')).toBeFocused();

  await page.getByTestId('ops-maintenance-toggle').click();
  await page.getByTestId('ops-maintenance-dialog-confirm').click();
  await expect(page.getByTestId('ops-maintenance-state')).toHaveText('On.');
  try {
    await expect
      .poll(async () => (await call('GET', '/entitlements/me', { token: member.token })).status, { timeout: 15_000 })
      .toBe(503);
    // The admin API is exempt, so this page can still turn it off.
    await page.reload();
    await expect(page.getByTestId('ops-maintenance-state')).toHaveText('On.');
  } finally {
    await page.getByTestId('ops-maintenance-toggle').click();
    await page.getByTestId('ops-maintenance-dialog-confirm').click();
  }
  await expect(page.getByTestId('ops-maintenance-state')).toHaveText('Off.');

  await page.getByTestId('ops-version-web').fill('1.2');
  await expect(page.getByTestId('ops-versions-save')).toBeDisabled();
  await page.getByTestId('ops-version-web').fill('0.0.0');
  await expect(page.getByTestId('ops-versions-save')).toBeEnabled();

  const key = `test.ui${RUN}`;
  await page.getByLabel('New flag key').fill(key);
  await page.getByLabel('Description').fill('Created by the admin UI test');
  await page.getByTestId('ops-flag-add').click();
  const toggle = page.getByRole('switch', { name: `${key} off` });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(page.getByRole('switch', { name: `${key} on` })).toHaveAttribute('aria-checked', 'true');
  const config = await call('GET', '/app/config');
  expect(config.body.flags[key]).toBe(true);
  await page.getByRole('button', { name: `Remove ${key}` }).click();
  await expect(page.getByRole('switch', { name: new RegExp(key) })).toHaveCount(0);
});

test('AC4 announcements: confirm names the audience, then the announcement is listed', async ({ page }) => {
  await signIn(page);
  await page.goto(`${ADMIN}/broadcasts`);
  await checkPage(page);
  const title = `Diwali hours ${RUN}`;
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Message').fill('Our support team is away on 1 and 2 November.');
  await page.getByLabel('Audience').selectOption('prime');
  await page.getByTestId('broadcast-send').click();
  await expect(page.getByTestId('broadcast-dialog')).toContainText('Prime members only');
  await page.getByTestId('broadcast-dialog-confirm').click();
  // Prime may have no members in this database; both outcomes are plain sentences, never codes.
  const outcome = page.getByTestId('broadcasts-notice').or(page.getByTestId('broadcasts-error'));
  await expect(outcome).toHaveText(/Announcement queued|Nobody is in that audience/);
  if (await page.getByTestId('broadcasts-error').isVisible()) {
    await page.getByLabel('Audience').selectOption('all');
    await page.getByTestId('broadcast-send').click();
    await page.getByTestId('broadcast-dialog-confirm').click();
    await expect(page.getByTestId('broadcasts-notice')).toContainText('Announcement queued');
  }
  await expect(page.getByTestId('broadcast-row').filter({ hasText: title })).toHaveCount(1);
});

test('AC5 profile lists: an added value is offered to members until it is hidden', async ({ page }) => {
  await signIn(page);
  await page.goto(`${ADMIN}/taxonomy`);
  await page.getByLabel('List').selectOption('occupation');
  const value = `Tailor ${RUN}`;
  await page.getByLabel('New value').fill(value);
  await page.getByTestId('taxonomy-add').click();
  await expect(page.getByTestId('taxonomy-notice')).toHaveText(`${value} added.`);
  await checkPage(page);
  const offered = async () => (await call('GET', '/taxonomy/occupation')).body.items.map((i: { value: string }) => i.value);
  expect(await offered()).toContain(value);

  await page.getByRole('switch', { name: `${value} shown` }).click();
  await expect(page.getByRole('switch', { name: `${value} hidden` })).toHaveAttribute('aria-checked', 'false');
  expect(await offered()).not.toContain(value);

  await page.getByTestId('taxonomy-value').fill(value);
  await page.getByTestId('taxonomy-add').click();
  await expect(page.getByTestId('taxonomy-error')).toHaveText('That value is already in the list.');
});

test('AC6 security alerts: an open alert is acknowledged and recorded', async ({ page }) => {
  const windowStart = new Date(Date.UTC(2020, 0, 1) + Math.floor(Math.random() * 1e9) * 60_000);
  const inserted = await db((c) =>
    c.query(`INSERT INTO "SecurityAlerts"("type","windowStart","windowMinutes","count","threshold","createdAt") VALUES ('auth.login_failed',$1,5,77,50,now()) RETURNING id`, [windowStart]),
  );
  const alertId = inserted.rows[0].id as string;

  await signIn(page);
  await page.goto(`${ADMIN}/security`);
  const row = page.getByTestId('security-row').filter({ hasText: '77 / 50' });
  await expect(row).toContainText('possible password guessing');
  await checkPage(page);
  await row.getByRole('button', { name: 'Acknowledge auth.login_failed' }).click();
  await expect(page.getByTestId('security-notice')).toHaveText('Alert acknowledged and recorded in the audit log.');
  await expect(page.getByTestId('security-row').filter({ hasText: '77 / 50' })).toHaveCount(0);

  const stored = await db((c) => c.query(`SELECT status, "acknowledgedBy" FROM "SecurityAlerts" WHERE id = $1`, [alertId]));
  expect(stored.rows[0].status).toBe('acknowledged');
  expect(stored.rows[0].acknowledgedBy).toBeTruthy();
  const audit = await db((c) => c.query(`SELECT 1 FROM "AdminAuditLog" WHERE action = 'security.alert.acknowledge' AND notes LIKE $1`, [`%${alertId}%`]));
  expect(audit.rows.length).toBe(1);

  await page.getByTestId('security-evaluate').click();
  await expect(page.getByTestId('security-notice')).toHaveText(/^Checked: /);
});

test('AC7 billing: a complimentary membership needs a reason, gives Prime, and can be revoked', async ({ page }) => {
  const member = await memberAt('approved');
  await signIn(page);
  await page.goto(`${ADMIN}/billing`);
  await expect(page.getByTestId('billing-state')).toHaveText(/Off \(launch mode\)|On:/);
  await checkPage(page);

  // The billing switch asks first; cancelling changes nothing.
  const before = await page.getByTestId('billing-state').innerText();
  await page.getByTestId('billing-toggle').click();
  await expect(page.getByTestId('billing-dialog')).toBeVisible();
  await page.getByTestId('billing-dialog-cancel').click();
  await expect(page.getByTestId('billing-state')).toHaveText(before);

  await page.getByLabel('Member user ID').fill(member.userId);
  await page.getByTestId('billing-member-lookup').click();
  await expect(page.getByTestId('billing-member-result')).toBeVisible();
  await page.getByTestId('billing-grant').click();
  await expect(page.getByTestId('billing-dialog-confirm')).toBeDisabled();
  await page.getByTestId('billing-grant-days').fill('15');
  await page.getByTestId('billing-reason').fill('Goodwill after a support issue');
  await expect(page.getByTestId('billing-dialog-confirm')).toBeEnabled();
  await page.getByTestId('billing-dialog-confirm').click();
  await expect(page.getByTestId('billing-notice')).toContainText('given for 15 days');

  const granted = page.getByTestId('billing-membership').filter({ hasText: 'adminGrant' }).filter({ hasText: 'active' });
  await expect(granted).toHaveCount(1);
  const mine = await call('GET', '/entitlements/me', { token: member.token });
  expect(mine.body.membership?.status).toBe('active');
  expect(mine.body.membership?.planCode).not.toBe('free');

  await granted.getByRole('button', { name: 'Revoke' }).click();
  await page.getByTestId('billing-reason').fill('Given by mistake in a test');
  await page.getByTestId('billing-dialog-confirm').click();
  await expect(page.getByTestId('billing-notice')).toHaveText('Membership revoked.');
  await expect(page.getByTestId('billing-membership').filter({ hasText: 'adminGrant' }).filter({ hasText: 'active' })).toHaveCount(0);

  const created = await db((c) => c.query(`SELECT notes FROM "AdminAuditLog" WHERE action = 'BILLING_GRANT_CREATED' AND notes LIKE $1`, [`user=${member.userId} %`]));
  expect(created.rows).toHaveLength(1);
  expect(created.rows[0].notes).toContain('reason=Goodwill after a support issue');
  const membershipId = /membership=([0-9a-f-]{36})/.exec(created.rows[0].notes)?.[1];
  const revoked = await db((c) => c.query(`SELECT 1 FROM "AdminAuditLog" WHERE action = 'BILLING_GRANT_REVOKED' AND notes LIKE $1`, [`membership=${membershipId} %`]));
  expect(revoked.rows).toHaveLength(1);
  const after = await call('GET', '/entitlements/me', { token: member.token });
  expect(after.body.membership?.status === 'active' && after.body.membership?.planCode !== 'free').toBe(false);
});

test('AC8 a refused action shows a plain sentence, never a code', async ({ page }) => {
  await signIn(page);
  await page.goto(`${ADMIN}/billing`);
  await page.getByLabel('Member user ID').fill(randomUUID());
  await page.getByTestId('billing-member-lookup').click();
  // An unknown member has no orders or memberships: an empty, not an error.
  await expect(page.getByTestId('billing-member-result')).toContainText('None.');
  await page.goto(`${ADMIN}/support/${randomUUID()}`);
  await expect(page.getByTestId('support-ticket-error')).toHaveText('That ticket no longer exists.');
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/[A-Z]{2,}_[A-Z_]+/);
});

test('AC9 reports: a hidden member is reviewed with the evidence, and dismissing shows them again', async ({ page }) => {
  const target = await memberAt('approved');
  const reporters = [await memberAt('approved'), await memberAt('approved'), await memberAt('approved')];
  const evidence = JSON.stringify({ messages: [{ id: randomUUID(), senderId: target.userId, createdAt: new Date().toISOString(), deletedAt: null, text: `Pay the fee first ${RUN}` }] });
  const reportIds: string[] = [];
  for (const reporter of reporters) {
    const inserted = await db((c) =>
      c.query(`INSERT INTO "Reports"("reporterId","targetUserId","reasonCode","priority","details","evidence") VALUES ($1,$2,'scam','critical','Asked for money',$3::jsonb) RETURNING id`, [reporter.userId, target.userId, evidence]),
    );
    reportIds.push(inserted.rows[0].id);
  }
  await db((c) => c.query(`UPDATE "Users" SET "hiddenForReportsAt" = now() WHERE id = $1`, [target.userId]));
  await db((c) => c.query(`INSERT INTO "ModerationActions"("targetUserId",action,"reportId",note) VALUES ($1,'autoHide',$2,'3 members reported this profile within 30 days')`, [target.userId, reportIds[2]]));

  await signIn(page);
  await page.goto(`${ADMIN}/reports`);
  const rows = page.getByTestId('report-row').filter({ hasText: 'Hidden' });
  await expect(rows.first()).toBeVisible();
  await checkPage(page);
  await page.goto(`${ADMIN}/reports/${reportIds[0]}`);
  await expect(page.getByTestId('evidence-message')).toContainText(`Pay the fee first ${RUN}`);
  await expect(page.getByTestId('evidence-message')).toContainText('Reported member');
  await expect(page.getByTestId('report-history')).toContainText('Hidden automatically by the system');
  await checkPage(page);

  await page.getByTestId('report-dismiss').click();
  await expect(page.getByTestId('report-dialog-confirm')).toBeDisabled();
  await page.getByTestId('report-note').fill('Fee was for a wedding hall booking');
  await page.getByTestId('report-dialog-confirm').click();
  await expect(page.getByTestId('report-notice')).toHaveText('Report dismissed.');
  await expect(page.getByTestId('report-history')).toContainText('Shown again by the system');
  await expect(page.getByTestId('report-unhide')).toHaveCount(0);
  const hidden = await db((c) => c.query(`SELECT "hiddenForReportsAt" FROM "Users" WHERE id = $1`, [target.userId]));
  expect(hidden.rows[0].hiddenForReportsAt).toBeNull();
});

test('AC10 past the ID-view limit the review screen asks for a reason and then opens the document', async ({ page }) => {
  const member = await memberAt('submitted');
  const seen: string[] = [];
  // Like the server past the limit: every view without a reason is refused (the dev build may load the page twice).
  await page.route('**/id-document*', async (route) => {
    seen.push(route.request().url());
    if (!route.request().url().includes('reason=')) {
      await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ statusCode: 400, code: 'ID_VIEW_REASON_REQUIRED', message: 'x', details: { limit: 20 } }) });
      return;
    }
    await route.continue();
  });
  await signIn(page);
  await page.goto(`${ADMIN}/profiles/${member.userId}`);
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(page.getByTestId('id-reason-form')).toBeVisible();
  await expect(page.getByTestId('id-reason-open')).toBeDisabled();
  await checkPage(page);
  await page.getByTestId('id-reason').fill('Checking a fraud report');
  await page.getByTestId('id-reason-open').click();
  await expect(page.getByTestId('id-document')).toBeVisible();
  expect(seen.at(-1)).toContain('reason=Checking%20a%20fraud%20report');
  const audit = await db((c) => c.query(`SELECT notes FROM "AdminAuditLog" WHERE action = 'VIEW_DOCUMENT' AND "targetId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [member.userId]));
  expect(audit.rows[0].notes).toBe('Checking a fraud report');
});

test('AC11 billing: a new price is added hidden, and seller details are saved for new invoices', async ({ page }) => {
  const admin = await adminToken();
  const sellerRow = await db((c) => c.query(`SELECT value, "updatedAt", "updatedBy" FROM "AppSettings" WHERE key = 'billing.seller'`));
  // A unique amount so this run's price is easy to find and remove.
  const rupees = `${1000 + (Date.now() % 8999)}.25`;
  const paise = Math.round(Number(rupees) * 100);
  try {
    await signIn(page);
    await page.goto(`${ADMIN}/billing`);

    // Price: the button stays off until the amount is a real rupee amount.
    await expect(page.getByTestId('price-add')).toBeDisabled();
    await page.getByTestId('price-amount').fill('12.345');
    await expect(page.getByTestId('price-add')).toBeDisabled();
    await page.getByTestId('price-amount').fill(rupees);
    await page.getByTestId('price-interval').selectOption('quarter');
    await expect(page.getByTestId('price-days')).toHaveValue('90');
    await page.getByTestId('price-add').click();
    await expect(page.getByTestId('billing-notice')).toContainText('Price added, hidden');
    const added = await db((c) => c.query(`SELECT interval, "durationDays", "isActive" FROM "PlanPrices" WHERE "amountMinor" = $1`, [paise]));
    expect(added.rows).toEqual([{ interval: 'quarter', durationDays: 90, isActive: false }]);

    // Seller: a malformed GSTIN keeps Save off; a valid change is saved and served.
    await expect(page.getByTestId('seller-name')).toBeVisible();
    await page.getByTestId('seller-gstin').fill('24ABC');
    await expect(page.getByTestId('seller-save')).toBeDisabled();
    await page.getByTestId('seller-gstin').fill('24ABCDE1234F1Z5');
    await page.getByTestId('seller-name').fill('Dhobi Matrimony Test Services');
    await page.getByTestId('seller-address').fill('1 Test Road, Ahmedabad');
    await page.getByTestId('seller-state').fill(`Gujarat ${RUN}`);
    await page.getByTestId('seller-save').click();
    await expect(page.getByTestId('billing-notice')).toHaveText('Seller details saved. New invoices show them.');
    const served = (await call('GET', '/admin/billing/seller', { token: admin })).body;
    expect(served).toMatchObject({ state: `Gujarat ${RUN}`, gstin: '24ABCDE1234F1Z5' });

    await checkPage(page);
  } finally {
    await db((c) => c.query(`DELETE FROM "PlanPrices" WHERE "amountMinor" = $1 AND "isActive" = false`, [paise]));
    // Put the seller setting back exactly as it was (it may not have existed).
    await db(async (c) => {
      await c.query(`DELETE FROM "AppSettings" WHERE key = 'billing.seller'`);
      const row = sellerRow.rows[0];
      if (row) await c.query(`INSERT INTO "AppSettings"(key, value, "updatedAt", "updatedBy") VALUES ('billing.seller', $1, $2, $3)`, [row.value, row.updatedAt, row.updatedBy]);
    });
  }
});

test('AC12 coupons and referrals: a coupon is created, listed and switched off; the referral totals show', async ({ page }) => {
  const code = `ADM${RUN}`.toUpperCase().slice(0, 30);
  try {
    await signIn(page);
    await page.goto(`${ADMIN}/billing`);
    await expect(page.getByTestId('referral-totals')).toContainText('Links opened');

    await expect(page.getByTestId('coupon-create')).toBeDisabled();
    await page.getByTestId('coupon-code').fill(code.toLowerCase());
    await page.getByTestId('coupon-value').fill('95');
    await expect(page.getByTestId('coupon-create')).toBeDisabled();
    await page.getByTestId('coupon-value').fill('15');
    await page.getByTestId('coupon-limit').fill('50');
    await page.getByTestId('coupon-create').click();
    await expect(page.getByTestId('billing-notice')).toContainText('Coupon created');
    const row = page.getByTestId('coupon-row').filter({ hasText: code });
    await expect(row).toContainText('15% off');
    await expect(row).toContainText('0 / 50');
    await expect(row).toContainText('On');

    await row.getByTestId('coupon-toggle').click();
    await expect(page.getByTestId('billing-notice')).toContainText('Coupon switched off');
    await expect(row).toContainText('Off');
    const stored = await db((c) => c.query(`SELECT kind, value, "maxRedemptions", "isActive" FROM "Coupons" WHERE code = $1`, [code]));
    expect(stored.rows).toEqual([{ kind: 'percent', value: 15, maxRedemptions: 50, isActive: false }]);
  } finally {
    await db((c) => c.query(`DELETE FROM "Coupons" WHERE code = $1`, [code]));
  }
});

test('AC13 success stories (phase 3 story 4): a consented story is approved from the queue, another is rejected with a reason', async ({ page }) => {
  const a = await memberAt('approved');
  const b = await memberAt('approved');
  const c = await memberAt('approved');
  const d = await memberAt('approved');
  const story = 'We met on the app, our families liked each other, and we married last winter in Surat.';
  const insert = (x: { userId: string }, y: { userId: string }, names: string) =>
    db((cl) => cl.query(`INSERT INTO "SuccessStories"("submittedBy","partnerId","displayNames",story,status,"partnerConsentAt") VALUES ($1,$2,$3,$4,'pendingReview',now()) RETURNING id`, [x.userId, y.userId, names, story]));
  const approveNames = `Asha & Ravi ${RUN}`;
  const rejectNames = `Meera & Karan ${RUN}`;
  await insert(a, b, approveNames);
  await insert(c, d, rejectNames);

  await signIn(page);
  await page.goto(`${ADMIN}/success-stories`);
  const approveRow = page.getByTestId('stories-row').filter({ hasText: approveNames });
  await expect(approveRow).toContainText('married last winter');
  await checkPage(page);
  await approveRow.getByTestId('stories-approve').click();
  await expect(page.getByTestId('stories-notice')).toContainText('Published');
  await expect(approveRow).toHaveCount(0);

  const rejectRow = page.getByTestId('stories-row').filter({ hasText: rejectNames });
  await rejectRow.getByTestId('stories-reject').click();
  await expect(page.getByTestId('stories-reject-dialog-confirm')).toBeDisabled();
  await page.getByTestId('stories-reject-reason').fill('Please remove the surname.');
  await page.getByTestId('stories-reject-dialog-confirm').click();
  await expect(page.getByTestId('stories-notice')).toContainText('rejected');

  const stored = await db((cl) => cl.query(`SELECT "displayNames", status, "rejectReason" FROM "SuccessStories" WHERE "displayNames" = ANY($1) ORDER BY "displayNames"`, [[approveNames, rejectNames]]));
  expect(stored.rows).toEqual([
    { displayNames: approveNames, status: 'published', rejectReason: null },
    { displayNames: rejectNames, status: 'rejected', rejectReason: 'Please remove the surname.' },
  ]);
  const pub = await call('GET', '/public/success-stories');
  expect(pub.body.items.some((s: { displayNames: string }) => s.displayNames === approveNames)).toBe(true);
});

test('AC14 analytics (phase 3 story 9): funnel and cohorts show; an experiment is created, started and stopped', async ({ page }) => {
  await db((cl) => cl.query(`UPDATE "Experiments" SET status='stopped', "stoppedAt"=now() WHERE status='running' AND surface='paywall'`));
  const key = `pay-ui-${RUN}`;
  await signIn(page);
  await page.goto(`${ADMIN}/analytics`);
  await expect(page.getByTestId('analytics-funnel-registered')).toHaveText(/^\d+$/);
  await expect(page.getByTestId('analytics-cohort-row').first()).toBeVisible();
  await checkPage(page);

  await page.getByTestId('experiment-key').fill(key);
  await page.getByTestId('experiment-surface').selectOption('paywall');
  await expect(page.getByTestId('experiment-create')).toBeDisabled();
  await page.getByTestId('experiment-weight-control').fill('50');
  await page.getByTestId('experiment-weight-longest_first').fill('50');
  await page.getByTestId('experiment-create').click();
  await expect(page.getByTestId('analytics-notice')).toContainText('draft');
  const row = page.getByTestId('experiment-row').filter({ hasText: key });
  await expect(row.getByTestId('experiment-status')).toContainText('paywall · draft');
  await row.getByTestId('experiment-start').click();
  await expect(row.getByTestId('experiment-status')).toContainText('running');
  await row.getByTestId('experiment-stop').click();
  await expect(row.getByTestId('experiment-status')).toContainText('stopped');
  const audit = await db((cl) => cl.query(`SELECT action FROM "AdminAuditLog" WHERE notes = $1 ORDER BY "createdAt"`, [`key=${key}`]));
  expect(audit.rows.map((r: { action: string }) => r.action)).toEqual(['EXPERIMENT_STARTED', 'EXPERIMENT_STOPPED']);
});

test('AC15 Elite RM workspace (phase 3 story 8): enrol a member, propose an introduction, schedule a meeting with private notes', async ({ page }) => {
  const bride = await memberAt('approved');
  const groom = await memberAt('approved');
  await db((cl) => cl.query(`UPDATE "Users" SET gender = 'female' WHERE id = $1`, [bride.userId]));
  await db((cl) => cl.query(`UPDATE "Users" SET gender = 'male' WHERE id = $1`, [groom.userId]));
  const ref = async (userId: string) => (await db((cl) => cl.query(`SELECT "profileRef" FROM "Profiles" WHERE "userId" = $1`, [userId]))).rows[0].profileRef as string;
  try {
    await signIn(page);
    await page.goto(`${ADMIN}/elite`);
    await page.getByTestId('elite-enrol-ref').fill(await ref(bride.userId));
    await page.getByTestId('elite-enrol-submit').click();
    await expect(page.getByTestId('elite-notice')).toContainText('enrolled');
    await checkPage(page);

    const name = (await db((cl) => cl.query(`SELECT name FROM "Users" WHERE id = $1`, [bride.userId]))).rows[0].name as string;
    await page.getByTestId('elite-client-row').filter({ hasText: name }).first().getByTestId('elite-client-open').click();
    await expect(page.getByTestId('elite-detail')).toBeVisible();
    await page.getByTestId('elite-intro-ref').fill(await ref(groom.userId));
    await page.getByTestId('elite-intro-note').fill('Both families value education and live close to each other.');
    await page.getByTestId('elite-intro-submit').click();
    await expect(page.getByTestId('elite-notice')).toContainText('Introduction proposed');
    await expect(page.getByTestId('elite-intro-status').first()).toHaveText('Waiting for the client');

    const tomorrow = new Date(Date.now() + 86_400_000);
    const local = new Date(tomorrow.getTime() - tomorrow.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    await page.getByTestId('elite-meeting-at').fill(local);
    await page.getByTestId('elite-meeting-agenda').fill('First call to understand preferences');
    await page.getByTestId('elite-meeting-submit').click();
    await expect(page.getByTestId('elite-notice')).toContainText('Meeting scheduled');
    await page.getByTestId('elite-meeting-notes').first().fill('Prefers a groom in Ahmedabad.');
    await page.getByTestId('elite-meeting-save').first().click();
    await expect(page.getByTestId('elite-notice')).toContainText('Notes saved');
    await checkPage(page);
    const stored = await db((cl) => cl.query(`SELECT notes, agenda FROM "EliteMeetings" WHERE "clientId" = $1`, [bride.userId]));
    expect(stored.rows).toEqual([{ notes: 'Prefers a groom in Ahmedabad.', agenda: 'First call to understand preferences' }]);
  } finally {
    await db((cl) => cl.query(`DELETE FROM "EliteClients" WHERE "userId" = $1`, [bride.userId]));
  }
});

test('AC16 SEC-17: with step-up on, a sign-in from a new browser asks for the emailed code', async ({ page }) => {
  const seed = JSON.parse(readFileSync(SEED, 'utf8'));
  await db((c) => c.query(`update "AppSettings" set value='true'::jsonb where key='admin.newDeviceStepUp.enabled'`));
  try {
    await page.goto(`${ADMIN}/login`);
    await page.getByPlaceholder('admin@dhobimatrimony.com').fill(seed.email);
    await page.getByPlaceholder('••••••••').fill(seed.password);
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/admin/login') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Sign In to Console' }).click(),
    ]);
    const body = await response.json();
    expect(body.stepUpRequired).toBe(true);
    expect(body.accessToken).toBeUndefined();
    await expect(page.getByTestId('login-step-up')).toContainText('new device');
    await checkPage(page);
    await page.getByTestId('login-code').fill(body.devCode === '000000' ? '111111' : '000000');
    await page.getByTestId('login-code-submit').click();
    await expect(page.getByTestId('login-error')).toHaveText('That code is not right. Check the email and try again.');
    await page.getByTestId('login-code').fill(body.devCode);
    await page.getByTestId('login-code-submit').click();
    await page.waitForURL((u) => u.pathname === '/');

    // The same browser is now trusted: signing in again goes straight through.
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(`${ADMIN}/login`);
    if (await page.getByPlaceholder('admin@dhobimatrimony.com').isVisible()) {
      await page.getByPlaceholder('admin@dhobimatrimony.com').fill(seed.email);
      await page.getByPlaceholder('••••••••').fill(seed.password);
      await page.getByRole('button', { name: 'Sign In to Console' }).click();
    }
    await page.waitForURL((u) => u.pathname === '/');
  } finally {
    await db((c) => c.query(`update "AppSettings" set value='false'::jsonb where key='admin.newDeviceStepUp.enabled'`));
  }
});

test('AC17 live events (phase 3 story 7): create an event, then mute and remove a registered member', async ({ page }) => {
  await db((c) => c.query(`update "AppSettings" set value='true'::jsonb where key='events.enabled'`));
  try {
    await signIn(page);
    await page.goto(`${ADMIN}/events`);
    await checkPage(page);
    const title = `Admin meetup ${RUN}`;
    const start = new Date(Date.now() + 2 * 86400_000);
    const local = new Date(start.getTime() - start.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    await page.getByTestId('event-title').fill(title);
    await page.getByTestId('event-starts').fill(local);
    await page.getByTestId('event-capacity').fill('5');
    await page.getByTestId('event-create').click();
    const row = page.getByTestId('event-row').filter({ hasText: title });
    await expect(row).toContainText('0/5 registered');

    const eventId = (await db((c) => c.query(`select id from "LiveEvents" where title=$1`, [title]))).rows[0].id;
    const m = await memberAt('approved');
    expect((await call('POST', `/events/${eventId}/register`, { token: m.token })).status).toBe(200);
    await page.reload();
    await page.getByTestId('event-row').filter({ hasText: title }).getByTestId('event-open').click();
    const participant = page.getByTestId('event-participant').first();
    await participant.getByTestId('event-mute').click();
    await expect(page.getByTestId('event-participant').first()).toContainText('muted');
    await page.getByTestId('event-participant').first().getByTestId('event-remove').click();
    await expect(page.getByTestId('event-participant-status').first()).toHaveText('removed');
    await checkPage(page);
  } finally {
    await db((c) => c.query(`update "AppSettings" set value='false'::jsonb where key='events.enabled'`));
  }
});

test('AC18 SEC-36 account recovery: needs an identity check and moves the member to the new email', async ({ page }) => {
  const m = await memberAt('approved');
  const ref = (await db((c) => c.query(`select "profileRef" from "Profiles" where "userId"=$1`, [m.userId]))).rows[0].profileRef;
  await signIn(page);
  await page.goto(`${ADMIN}/recovery`);
  await checkPage(page);
  const newEmail = `recovered${RUN}@example.test`;
  await page.getByTestId('recovery-member').fill(ref);
  await page.getByTestId('recovery-email').fill(newEmail);
  await page.getByTestId('recovery-proof').selectOption('videoCall');
  await expect(page.getByTestId('recovery-submit')).toBeDisabled();
  await page.getByTestId('recovery-note').fill('Face matched the KYC selfie on a video call');
  await page.getByTestId('recovery-submit').click();
  await expect(page.getByText('the old email can undo this for 72 hours')).toBeVisible();
  expect((await db((c) => c.query(`select email from "Users" where id=$1`, [m.userId]))).rows[0].email).toBe(newEmail);
});
