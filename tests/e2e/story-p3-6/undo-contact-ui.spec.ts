/**
 * Phase 2 SEC-36 (UserWeb): the old email's undo link puts the old login details back once, then sends the owner to
 * "Forgot password". Real backend on 3101 and the test database. Viewport 360 x 780.
 */
import { expect, test } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { adminToken, call, db } from '../userweb/support';
import { memberAt } from '../story5b/support5b';

const USER = 'http://localhost:5190';

test('AC1 the undo link restores the old email once and points to Forgot password', async ({ page }) => {
  const m = await memberAt('approved');
  const before = (await db((c) => c.query(`select email from "Users" where id=$1`, [m.userId]))).rows[0].email;
  const A = await adminToken();
  const s = Date.now().toString().slice(-8);
  const rec = await call('POST', `/admin/users/${m.userId}/recover-contact`, { token: A, body: { newEmail: `moved${s}@example.test`, identityProof: 'videoCall', proofNote: 'Face matched the KYC selfie on a video call' } });
  expect(rec.status).toBe(200);

  await page.goto(`${USER}/undo-contact-change?t=${rec.body.devUndoToken}`);
  await expect(page.getByRole('heading', { name: 'Undo a change to your account' })).toBeVisible();
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
  await page.getByTestId('undo-submit').click();
  await expect(page.getByTestId('undo-done')).toContainText('signed out');
  await expect(page.getByRole('link', { name: 'Set a new password' })).toHaveAttribute('href', '/forgot-password');
  expect((await db((c) => c.query(`select email from "Users" where id=$1`, [m.userId]))).rows[0].email).toBe(before);

  // The same link cannot be used twice; a broken link says so without calling the server.
  await page.goto(`${USER}/undo-contact-change?t=${rec.body.devUndoToken}`);
  await page.getByTestId('undo-submit').click();
  await expect(page.getByTestId('undo-error')).toContainText('already been used');
  await page.goto(`${USER}/undo-contact-change?t=broken`);
  await expect(page.getByTestId('undo-invalid')).toBeVisible();
});
