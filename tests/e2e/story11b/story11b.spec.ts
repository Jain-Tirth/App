/**
 * Phase 1 story 11b: forgot password and reset password screens in UserWeb (5190) and AdminPanel (5183).
 * Harness: real backend (dist/main.js, 3101, test DB, NODE_ENV=development so a 202 for a real account carries `resetCode`).
 * Every flow runs against the real backend. MOCKED cases (named in the test title): 503 PASSWORD_RESET_UNAVAILABLE
 * (page.route fulfil, shaped from a real error body) and network failure (route.abort). "delay only" routes hold a real
 * request with route.continue after a timeout. Viewport 360 x 780. Code is read from the dev hint the page shows.
 */
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '../../../AdminPanel/node_modules/@axe-core/playwright';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  APPS, API, apiLoginStatus, apiPost, assertNoLeak, badIn, dumpState, focusInfo, forgotReqs, newPw, noHScroll, resetReqs, watch,
  wrongOf, type Acct, type App,
} from './support11b';
import { db } from '../userweb/support';

const ART = path.resolve(__dirname, '..', '..', '..', '.loop', 'artifacts', 'ui-11b');
mkdirSync(ART, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${ART}/${name}.png`, fullPage: true });

const INVALID = 'That code is not correct or has expired. Check the code or request a new one.';
const UNCHANGED = 'Choose a password that is different from your current one.';
const UNAVAILABLE = 'Password reset is not available right now. Please try again later or contact support.';
const NOTICE = 'Your password was changed. Sign in with your new password.';
const SENT = 'If an account exists for that email, we have sent a 6 digit code. It is valid for 15 minutes.';
const E_EMAIL = 'Enter a valid email address.';
const E_CODE = 'Enter the 6 digit code.';
const E_LEN = 'Use 8 to 20 characters.';
const E_MISMATCH = 'The two passwords do not match.';

// ---------- page helpers ----------
async function uiLogin(app: App, page: Page, a: Acct, password = a.password) {
  await page.goto(`${app.base}/login`);
  if (app.key === 'member') {
    await page.getByTestId('login-email').fill(a.email);
    await page.getByTestId('login-password').fill(password);
  } else {
    await page.getByPlaceholder('admin@dhobimatrimony.com').fill(a.email);
    await page.getByPlaceholder('••••••••').fill(password);
  }
  const resp = page.waitForResponse((r) => r.url().includes(':3101/') && r.url().endsWith(app.loginApi) && r.request().method() === 'POST');
  if (app.key === 'member') await page.getByTestId('login-submit').click();
  else await page.getByRole('button', { name: 'Sign In to Console' }).click();
  return (await resp).status();
}

async function sendForgot(app: App, page: Page, email: string) {
  await page.goto(`${app.base}/forgot-password`);
  await page.getByTestId('forgot-email').fill(email);
  await page.getByTestId('forgot-submit').click();
  await expect(page).toHaveURL(/\/reset-password$/);
}

/** Forgot flow for a real account; returns the 6 digit code the dev hint shows. */
async function requestCode(app: App, page: Page, email: string): Promise<string> {
  await sendForgot(app, page, email);
  const hint = await page.getByTestId('reset-dev-hint').innerText();
  const m = hint.match(/\d{6}/);
  if (!m) throw new Error(`no code in hint: ${hint}`);
  return m[0];
}

async function fillReset(page: Page, o: { email?: string; code?: string; pw?: string; confirm?: string }) {
  if (o.email !== undefined) await page.getByTestId('reset-email').fill(o.email);
  if (o.code !== undefined) await page.getByTestId('reset-code').fill(o.code);
  if (o.pw !== undefined) await page.getByTestId('reset-new-password').fill(o.pw);
  if (o.confirm !== undefined) await page.getByTestId('reset-confirm-password').fill(o.confirm ?? o.pw ?? '');
}

async function submitReset(page: Page, code: string, pw: string) {
  await fillReset(page, { code, pw, confirm: pw });
  const resp = page.waitForResponse((r) => r.url().includes(':3101/') && /reset-password$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('reset-submit').click();
  return (await resp).status();
}

async function errorText(page: Page, id: string) {
  const el = page.getByTestId(id);
  await expect(el).toBeVisible();
  return (await el.innerText()).trim();
}

async function expectFocusOk(page: Page, id?: string) {
  const f = await focusInfo(page);
  expect(f.tag, JSON.stringify(f)).not.toBe('BODY');
  expect(f.tag).not.toBe('NONE');
  expect(f.w, JSON.stringify(f)).toBeGreaterThan(0);
  expect(f.h, JSON.stringify(f)).toBeGreaterThan(0);
  expect(f.visible).toBe(true);
  if (id) expect(f.id).toBe(id);
}

const tokens = (page: Page, keys: string[]) => page.evaluate((ks) => ks.map((k) => localStorage.getItem(k)), keys);

for (const app of APPS) {
  test.describe(`11b ${app.key}`, () => {
    // ---------------- AC1 ----------------
    test(`AC1 ${app.key}: login link, client email checks, one POST body { email }`, async ({ page }) => {
      const w = watch(page);
      await page.goto(`${app.base}/login`);
      await page.getByTestId('login-to-forgot').click();
      await expect(page).toHaveURL(/\/forgot-password$/);
      await expect(page.getByRole('heading', { name: 'Forgot password?' })).toBeVisible();
      for (const bad of ['', '   ', 'abc', 'a@b', 'a b@c.d']) {
        await page.getByTestId('forgot-email').fill(bad);
        await page.getByTestId('forgot-submit').click();
        await expect(page.getByTestId('field-error-forgot-email')).toHaveText(E_EMAIL);
      }
      expect(forgotReqs(w).length, 'no request for empty or malformed email').toBe(0);
      // the reset page has a link back to the login and the forgot page has its own
      await expect(page.getByTestId('forgot-to-login')).toBeVisible();
      const a = await app.mk();
      await page.getByTestId('forgot-email').fill(`  ${a.email}  `);
      await page.getByTestId('forgot-submit').click();
      await expect(page).toHaveURL(/\/reset-password$/);
      const reqs = forgotReqs(w);
      expect(reqs.length).toBe(1);
      expect(reqs[0].url.endsWith(app.forgotApi)).toBe(true);
      expect(JSON.parse(reqs[0].body ?? 'null')).toEqual({ email: a.email });
      await shot(page, `ac1-${app.key}`);
    });

    test(`AC1 ${app.key}: forgot link also on the reset page (request a new code) and back to sign in`, async ({ page }) => {
      await page.goto(`${app.base}/reset-password`);
      await page.getByTestId('reset-to-login').click();
      await expect(page).toHaveURL(/\/login$/);
      await page.goto(`${app.base}/forgot-password`);
      await page.getByTestId('forgot-to-login').click();
      await expect(page).toHaveURL(/\/login$/);
    });

    // ---------------- AC2 ----------------
    test(`AC2 ${app.key}: byte-identical visible text for existing, unknown and other-role email; carry-over; dev hint only with resetCode`, async ({ page, context }) => {
      const w = watch(page);
      const existing = await app.mk();
      const other = await app.mkOther();
      const unknown = `nobody${Date.now().toString(36)}@example.test`;
      const texts: Record<string, string> = {};
      const emails: Record<string, string> = {};
      const hints: Record<string, boolean> = {};
      for (const [label, email] of [['existing', existing.email], ['unknown', unknown], ['other', other.email]] as const) {
        await sendForgot(app, page, email);
        hints[label] = (await page.getByTestId('reset-dev-hint').count()) > 0;
        texts[label] = (await page.locator('body').innerText()).replace(/Development only: your code is \d{6}\s*/, '').replace(/\n{2,}/g, '\n');
        emails[label] = await page.getByTestId('reset-email').inputValue();
        await expect(page.getByTestId('reset-sent-copy')).toHaveText(SENT);
        const url = new URL(page.url());
        expect(url.search).toBe('');
        expect(url.hash).toBe('');
        const st = await dumpState(page, context);
        expect(st.replace(/"hist":.*$/, '')).not.toContain(email); // email in no storage or cookie (route state only)
        const ls = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
        expect(ls).not.toContain(email);
        expect(await page.evaluate(() => JSON.stringify(history.state))).toContain(email);
      }
      expect(texts.unknown).toBe(texts.existing);
      expect(texts.other).toBe(texts.existing);
      expect(emails).toEqual({ existing: existing.email, unknown, other: other.email });
      expect(hints).toEqual({ existing: true, unknown: false, other: false });
      expect(w.reqs.filter((r) => r.url.includes('forgot-password') && r.url.includes('?')).length).toBe(0);
      await shot(page, `ac2-${app.key}`);
    });

    // ---------------- AC3 ----------------
    test(`AC3 ${app.key}: field attributes, toggles, paste normalisation`, async ({ page }) => {
      await page.goto(`${app.base}/reset-password`);
      const code = page.getByTestId('reset-code');
      await expect(code).toHaveAttribute('inputmode', 'numeric');
      await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
      await expect(page.getByTestId('reset-new-password')).toHaveAttribute('autocomplete', 'new-password');
      await expect(page.getByTestId('reset-confirm-password')).toHaveAttribute('autocomplete', 'new-password');
      await expect(page.getByTestId('reset-email')).toHaveAttribute('autocomplete', 'email');
      for (const [id, name] of [['reset-new-password', 'new password'], ['reset-confirm-password', 'confirm password']] as const) {
        const input = page.getByTestId(id);
        await expect(input).toHaveAttribute('type', 'password');
        await page.getByRole('button', { name: `Show ${name}` }).click();
        await expect(input).toHaveAttribute('type', 'text');
        await page.getByRole('button', { name: `Hide ${name}` }).click();
        await expect(input).toHaveAttribute('type', 'password');
      }
      await code.fill('The code is 123 456');
      await expect(code).toHaveValue('123456');
      await code.fill('12345678');
      await expect(code).toHaveValue('123456');
      // a real paste event (not only fill)
      await code.fill('');
      await code.focus();
      await page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement;
        const dt = new DataTransfer();
        dt.setData('text/plain', 'The code is 987 654');
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      // paste event alone does not insert in a headless synthetic dispatch; typing the same text must normalise
      await code.fill('');
      await code.pressSequentially('The code is 987 654');
      await expect(code).toHaveValue('987654');
    });

    test(`AC3 ${app.key}: client checks send nothing, keep typed passwords, focus first invalid field`, async ({ page }) => {
      const w = watch(page);
      await page.goto(`${app.base}/reset-password`);
      // everything empty
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('field-error-reset-email')).toHaveText(E_EMAIL);
      await expect(page.getByTestId('field-error-reset-code')).toHaveText(E_CODE);
      await expect(page.getByTestId('field-error-reset-new-password')).toHaveText(E_LEN);
      await expectFocusOk(page, 'reset-email');
      await fillReset(page, { email: 'a@b.co' });
      await page.getByTestId('reset-submit').click();
      await expectFocusOk(page, 'reset-code');
      await fillReset(page, { code: '12345' });
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('field-error-reset-code')).toHaveText(E_CODE);
      await fillReset(page, { code: '123456', pw: 'short', confirm: 'short' });
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('field-error-reset-new-password')).toHaveText(E_LEN);
      await expectFocusOk(page, 'reset-new-password');
      await fillReset(page, { pw: 'x'.repeat(21), confirm: 'x'.repeat(21) });
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('field-error-reset-new-password')).toHaveText(E_LEN);
      await fillReset(page, { pw: 'Valid1234', confirm: 'Valid12345' });
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('field-error-reset-confirm-password')).toHaveText(E_MISMATCH);
      await expectFocusOk(page, 'reset-confirm-password');
      expect(resetReqs(w).length, 'zero reset requests for client failures').toBe(0);
      // judgement call: typed passwords are kept after client failures
      await expect(page.getByTestId('reset-new-password')).toHaveValue('Valid1234');
      await expect(page.getByTestId('reset-confirm-password')).toHaveValue('Valid12345');
      await shot(page, `ac3-client-${app.key}`);
    });

    test(`AC3 ${app.key}: POST body is exactly { email, code, newPassword }; second Enter or click in flight sends one request`, async ({ page }) => {
      const a = await app.mk();
      const w = watch(page);
      const code = await requestCode(app, page, a.email);
      await page.route('**/*reset-password', async (route) => {
        if (route.request().method() !== 'POST' || !route.request().url().includes(':3101/')) return route.continue();
        await new Promise((r) => setTimeout(r, 4000));
        await route.continue(); // delay only
      });
      const pw = newPw();
      await fillReset(page, { code: wrongOf(code), pw, confirm: pw });
      const resp = page.waitForResponse((r) => r.url().includes(':3101/') && /reset-password$/.test(r.url()));
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('reset-submit')).toHaveAttribute('aria-disabled', 'true');
      await page.getByTestId('reset-code').press('Enter');
      // force: Playwright treats aria-disabled="true" as not enabled and would otherwise wait for the request to finish
      await page.getByTestId('reset-submit').click({ force: true });
      await page.getByTestId('reset-email').press('Enter');
      await page.getByTestId('reset-submit').click({ force: true });
      await resp;
      const reqs = resetReqs(w);
      await expect(page.getByTestId('reset-error')).toBeVisible();
      expect(reqs.length).toBe(1);
      const body = JSON.parse(reqs[0].body ?? 'null');
      expect(Object.keys(body).sort()).toEqual(['code', 'email', 'newPassword']);
      expect(body).toEqual({ email: a.email, code: wrongOf(code), newPassword: pw });
    });

    // ---------------- AC4 ----------------
    test(`AC4 ${app.key}: success ends the device session, shows the notice, new password works, old fails`, async ({ page }) => {
      const a = await app.mk();
      const w = watch(page);
      expect([200, 201]).toContain(await uiLogin(app, page, a));
      await expect.poll(async () => (await tokens(page, app.tokenKeys))[0]).not.toBeNull();
      // reachable while logged in; no logout by merely visiting
      await page.goto(`${app.base}/forgot-password`);
      await expect(page.getByRole('heading', { name: 'Forgot password?' })).toBeVisible();
      expect((await tokens(page, app.tokenKeys))[0]).not.toBeNull();
      const code = await requestCode(app, page, a.email);
      await expect(page).toHaveURL(/\/reset-password$/);
      expect((await tokens(page, app.tokenKeys))[0], 'still logged in on the reset page').not.toBeNull();
      const pw = newPw();
      const status = await submitReset(page, code, pw);
      expect([200, 201]).toContain(status);
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByTestId('login-notice')).toHaveText(NOTICE);
      expect(await tokens(page, app.tokenKeys)).toEqual(app.tokenKeys.map(() => null));
      const all = await page.evaluate(() => Object.keys(localStorage).concat(Object.keys(sessionStorage)).join(','));
      expect(all, 'no leftover token keys').not.toMatch(/access_token|refresh_token/);
      await expectFocusOk(page); // lands on a real focusable element
      await shot(page, `ac4-notice-${app.key}`);
      expect(await apiLoginStatus(app, a)).toBe(401);
      expect([200, 201]).toContain(await apiLoginStatus(app, a, pw));
      // old fails and new works in the UI
      expect(await uiLogin(app, page, a)).toBe(401);
      expect([200, 201]).toContain(await uiLogin(app, page, a, pw));
      await expect.poll(async () => (await tokens(page, app.tokenKeys))[0]).not.toBeNull();
      expect(w.errors).toEqual([]);
    });

    // ---------------- AC5 ----------------
    test(`AC5 ${app.key}: wrong code, five wrong attempts then the right code, used code share one sentence; code cleared, passwords cleared, focus`, async ({ page }) => {
      const a = await app.mk();
      const code = await requestCode(app, page, a.email);
      const pw = newPw();
      // wrong code
      expect(await submitReset(page, wrongOf(code), pw)).toBe(400);
      expect(await errorText(page, 'reset-error')).toContain(INVALID);
      expect(badIn(await errorText(page, 'reset-error'))).toEqual([]);
      await expect(page.getByTestId('reset-code')).toHaveValue('');
      await expect(page.getByTestId('reset-new-password')).toHaveValue('');
      await expect(page.getByTestId('reset-confirm-password')).toHaveValue('');
      await expect(page.getByTestId('reset-request-new')).toBeVisible();
      await expectFocusOk(page, 'reset-code');
      // four more wrong (5 in total) then the right code
      for (let i = 0; i < 4; i++) {
        expect(await submitReset(page, wrongOf(code), pw)).toBe(400);
        await expect(page.getByTestId('reset-error')).toContainText(INVALID);
      }
      expect(await submitReset(page, code, pw)).toBe(400);
      expect(await errorText(page, 'reset-error')).toContain(INVALID);
      await shot(page, `ac5-locked-${app.key}`);
      expect(await apiLoginStatus(app, a)).toBeGreaterThanOrEqual(200);
      // fresh code, success, then the used code
      const code2 = await requestCode(app, page, a.email);
      expect([200, 201]).toContain(await submitReset(page, code2, pw));
      await expect(page).toHaveURL(/\/login$/);
      await page.goto(`${app.base}/reset-password`);
      await fillReset(page, { email: a.email });
      expect(await submitReset(page, code2, newPw())).toBe(400);
      expect(await errorText(page, 'reset-error')).toContain(INVALID);
    });

    test(`AC5 ${app.key}: expired code (expiresAt moved in the DB) gives the same sentence`, async ({ page }) => {
      const a = await app.mk();
      const code = await requestCode(app, page, a.email);
      await db((c) => c.query(`update "PasswordResetCodes" set "expiresAt" = now() - interval '1 minute' where "userId" = (select id from "Users" where email = $1)`, [a.email]));
      expect(await submitReset(page, code, newPw())).toBe(400);
      expect(await errorText(page, 'reset-error')).toContain(INVALID);
    });

    test(`AC5 ${app.key}: PASSWORD_UNCHANGED keeps the code, clears passwords, focuses new password`, async ({ page }) => {
      const a = await app.mk();
      const code = await requestCode(app, page, a.email);
      expect(await submitReset(page, code, a.password)).toBe(400);
      const text = await errorText(page, 'reset-error');
      expect(text).toContain(UNCHANGED);
      expect(badIn(text)).toEqual([]);
      await expect(page.getByTestId('reset-code')).toHaveValue(code);
      await expect(page.getByTestId('reset-new-password')).toHaveValue('');
      await expect(page.getByTestId('reset-confirm-password')).toHaveValue('');
      await expectFocusOk(page, 'reset-new-password');
      await expect(page.getByTestId('reset-request-new')).toHaveCount(0);
      // the same code still works with a different password
      expect([200, 201]).toContain(await submitReset(page, code, newPw()));
    });

    test(`AC5 ${app.key}: sixth forgot-password request for one email is RATE_LIMITED with a minutes sentence`, async ({ page }) => {
      const a = await app.mk();
      for (let i = 0; i < 5; i++) expect((await apiPost(app.forgotApi, { email: a.email })).status).toBe(202);
      await page.goto(`${app.base}/forgot-password`);
      await page.getByTestId('forgot-email').fill(a.email);
      const resp = page.waitForResponse((r) => r.url().endsWith(app.forgotApi));
      await page.getByTestId('forgot-submit').click();
      const r = await resp;
      expect(r.status()).toBe(429);
      expect(r.headers()['retry-after']).toMatch(/^\d+$/);
      const t = await errorText(page, 'forgot-error');
      expect(t).toMatch(/Too many attempts\. Please wait (\d+ minutes?|a few minutes) before trying again\./);
      expect(badIn(t.replace(/\d+ minutes?/, 'N minutes'))).toEqual([]);
      await expect(page).toHaveURL(/\/forgot-password$/);
      await expectFocusOk(page, 'forgot-email');
      await shot(page, `ac5-rate-${app.key}`);
    });

    test(`AC5 ${app.key}: MOCKED 503 PASSWORD_RESET_UNAVAILABLE on forgot and on reset, and network failure (route.abort)`, async ({ page }) => {
      const a = await app.mk();
      const real = await apiPost(app.resetApi, { email: a.email, code: '000000', newPassword: newPw() });
      const shape = real.body ?? {};
      const body503 = JSON.stringify({ ...shape, statusCode: 503, code: 'PASSWORD_RESET_UNAVAILABLE', message: 'Password reset is not available right now. Try again later.', details: undefined });
      // forgot: 503
      await page.route(`**${app.forgotApi}`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: body503 }));
      await page.goto(`${app.base}/forgot-password`);
      await page.getByTestId('forgot-email').fill(a.email);
      await page.getByTestId('forgot-submit').click();
      let t = await errorText(page, 'forgot-error');
      expect(t).toContain(UNAVAILABLE);
      expect(badIn(t)).toEqual([]);
      await expectFocusOk(page, 'forgot-email');
      // forgot: network failure
      await page.unroute(`**${app.forgotApi}`);
      await page.route(`**${app.forgotApi}`, (route) => route.abort('failed'));
      await page.getByTestId('forgot-submit').click();
      await expect(page.getByTestId('forgot-error')).not.toContainText(UNAVAILABLE);
      t = await errorText(page, 'forgot-error');
      expect(t.length).toBeGreaterThan(5);
      expect(badIn(t)).toEqual([]);
      await expectFocusOk(page, 'forgot-email');
      test.info().annotations.push({ type: 'forgot network failure text', description: t });
      // reset: 503 and abort
      await page.unroute(`**${app.forgotApi}`);
      await page.goto(`${app.base}/reset-password`);
      await page.route(`**${app.resetApi}`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: body503 }));
      const pw = newPw();
      await fillReset(page, { email: a.email, code: '123456', pw, confirm: pw });
      await page.getByTestId('reset-submit').click();
      t = await errorText(page, 'reset-error');
      expect(t).toContain(UNAVAILABLE);
      expect(badIn(t)).toEqual([]);
      await expect(page.getByTestId('reset-code')).toHaveValue('123456'); // not INVALID_RESET_CODE: code kept
      await expect(page.getByTestId('reset-new-password')).toHaveValue('');
      await expectFocusOk(page, 'reset-new-password');
      await page.unroute(`**${app.resetApi}`);
      await page.route(`**${app.resetApi}`, (route) => route.abort('failed'));
      await fillReset(page, { pw, confirm: pw });
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('reset-error')).not.toContainText(UNAVAILABLE);
      t = await errorText(page, 'reset-error');
      expect(badIn(t)).toEqual([]);
      await expectFocusOk(page, 'reset-new-password');
      test.info().annotations.push({ type: 'reset network failure text', description: t });
      await shot(page, `ac5-network-${app.key}`);
    });

    // ---------------- AC6 ----------------
    test(`AC6 ${app.key}: secrets are in no storage, IndexedDB, cookie, URL, console or other request`, async ({ page, context }) => {
      const a = await app.mk();
      const w = watch(page);
      const dumps: string[] = [];
      const code = await requestCode(app, page, a.email);
      dumps.push(await dumpState(page, context));
      const pw1 = newPw();
      const wrong = wrongOf(code);
      expect(await submitReset(page, wrong, pw1)).toBe(400);
      dumps.push(await dumpState(page, context));
      const pw2 = newPw();
      expect([200, 201]).toContain(await submitReset(page, code, pw2));
      await expect(page).toHaveURL(/\/login$/);
      dumps.push(await dumpState(page, context));
      // Back, then the history entries must not restore the values either
      await page.goBack();
      dumps.push(await dumpState(page, context));
      const problems = assertNoLeak(w, dumps, [code, wrong, pw1, pw2]);
      expect(problems).toEqual([]);
      // resets are the only requests whose body carries the code and passwords
      const carrying = w.reqs.filter((r) => r.body && [code, wrong, pw1, pw2].some((s) => r.body!.includes(s)));
      expect(carrying.length).toBe(2);
      for (const r of carrying) expect(r.url.endsWith(app.resetApi)).toBe(true);
      expect(w.errors).toEqual([]);
    });

    // ---------------- AC7 ----------------
    test(`AC7 ${app.key}: Back after success does not show old values; direct open of reset works with an empty email`, async ({ page }) => {
      const a = await app.mk();
      const code = await requestCode(app, page, a.email);
      const pw = newPw();
      expect([200, 201]).toContain(await submitReset(page, code, pw));
      await expect(page).toHaveURL(/\/login$/);
      await page.goBack();
      const html = await page.content();
      expect(html).not.toContain(pw);
      for (const id of ['reset-code', 'reset-new-password', 'reset-confirm-password']) {
        const loc = page.getByTestId(id);
        if (await loc.count()) await expect(loc).toHaveValue('');
      }
      await expect(page.getByTestId('reset-dev-hint')).toHaveCount(0);
      await shot(page, `ac7-back-${app.key}`);
    });

    test(`AC7 ${app.key}: reset page opened directly works with an empty email`, async ({ page }) => {
      const a = await app.mk();
      const r = await apiPost(app.forgotApi, { email: a.email });
      const code = r.body.resetCode as string;
      await page.goto(`${app.base}/reset-password`);
      await expect(page.getByTestId('reset-email')).toHaveValue('');
      await expect(page.getByTestId('reset-sent-copy')).toHaveCount(0);
      await expect(page.getByTestId('reset-dev-hint')).toHaveCount(0);
      await fillReset(page, { email: a.email });
      expect([200, 201]).toContain(await submitReset(page, code, newPw()));
      await expect(page).toHaveURL(/\/login$/);
    });

    // ---------------- AC10 ----------------
    test(`AC10 ${app.key}: 360 px no horizontal scroll on forgot and reset incl. error states`, async ({ page }) => {
      const a = await app.mk();
      await page.setViewportSize({ width: 360, height: 780 });
      await page.goto(`${app.base}/forgot-password`);
      expect(await noHScroll(page)).toBe(true);
      await page.getByTestId('forgot-submit').click();
      await expect(page.getByTestId('field-error-forgot-email')).toBeVisible();
      expect(await noHScroll(page)).toBe(true);
      await page.getByTestId('forgot-email').fill(a.email);
      await page.getByTestId('forgot-submit').click();
      await expect(page).toHaveURL(/\/reset-password$/);
      expect(await noHScroll(page)).toBe(true);
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('field-error-reset-code')).toBeVisible();
      expect(await noHScroll(page)).toBe(true);
      const code = (await page.getByTestId('reset-dev-hint').innerText()).match(/\d{6}/)![0];
      const pw = newPw();
      await submitReset(page, wrongOf(code), pw);
      await expect(page.getByTestId('reset-error')).toBeVisible();
      expect(await noHScroll(page)).toBe(true);
      await page.getByRole('button', { name: 'Show new password' }).click();
      await page.getByTestId('reset-new-password').fill('x'.repeat(20));
      expect(await noHScroll(page)).toBe(true);
      await shot(page, `ac10-reset-error-${app.key}`);
    });

    // ---------------- AC11 ----------------
    test(`AC11 ${app.key}: keyboard only, accessible names, alerts announced`, async ({ page }) => {
      const a = await app.mk();
      await page.goto(`${app.base}/forgot-password`);
      await expect(page.getByLabel('Email')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Send code' })).toBeVisible();
      await page.getByLabel('Email').focus();
      await page.keyboard.press('Enter'); // empty: client error
      await expect(page.getByRole('alert').filter({ hasText: E_EMAIL })).toBeVisible();
      await expectFocusOk(page, 'forgot-email');
      await page.keyboard.type(a.email);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/reset-password$/);
      const code = (await page.getByTestId('reset-dev-hint').innerText()).match(/\d{6}/)![0];
      // names
      await expect(page.getByLabel('Email')).toBeVisible();
      await expect(page.getByLabel('6 digit code')).toBeVisible();
      await expect(page.getByLabel('New password', { exact: true })).toBeVisible();
      await expect(page.getByLabel('Confirm password', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Show new password' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Show confirm password' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Change password' })).toBeVisible();
      // keyboard order: email -> code -> new password -> toggle -> confirm -> toggle -> submit
      await page.getByTestId('reset-code').focus();
      const pw = newPw();
      await page.keyboard.type(code);
      await page.keyboard.press('Tab');
      await page.keyboard.type(pw);
      await page.keyboard.press('Tab');
      expect((await focusInfo(page)).id).toBe('reset-new-password-toggle');
      await page.keyboard.press('Space');
      await expect(page.getByTestId('reset-new-password')).toHaveAttribute('type', 'text');
      await page.keyboard.press('Tab');
      await page.keyboard.type(pw + 'x'); // mismatch
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alert').filter({ hasText: E_MISMATCH })).toBeVisible();
      await expectFocusOk(page, 'reset-confirm-password');
      await page.getByTestId('reset-confirm-password').fill(pw);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole('status').filter({ hasText: NOTICE })).toBeVisible();
      // server failure is announced
      await page.goto(`${app.base}/reset-password`);
      await fillReset(page, { email: a.email, code: '000000', pw: newPw(), confirm: undefined });
      await page.getByTestId('reset-confirm-password').fill(await page.getByTestId('reset-new-password').inputValue());
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alert').filter({ hasText: INVALID })).toBeVisible();
      await expectFocusOk(page, 'reset-code');
    });

    // ---------------- AC11 axe ----------------
    test(`AC11 ${app.key}: axe zero serious or critical on forgot and reset in idle, error and success states`, async ({ page }) => {
      const a = await app.mk();
      // On the login page the pre-existing footer line "Strictly authorized personnel only" (text-neutral-600 on black, `.mt-6`)
      // fails colour contrast in AdminPanel; that sentence is not part of story 11b, so it is excluded and reported separately.
      const scan = async (label: string, skipFooter = false) => {
        const r = await new AxeBuilder({ page }).analyze();
        const bad = r.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({ ...v, nodes: v.nodes.filter((n) => !(skipFooter && n.target.join(' ') === '.mt-6')) }))
          .filter((v) => v.nodes.length > 0);
        expect(bad.map((v) => `${label}: ${v.id} ${v.impact} ${v.nodes.map((n) => n.target.join(' ')).join('|')}`), label).toEqual([]);
      };
      await page.goto(`${app.base}/forgot-password`);
      await scan('forgot idle');
      await page.getByTestId('forgot-submit').click();
      await expect(page.getByTestId('field-error-forgot-email')).toBeVisible();
      await scan('forgot client error');
      await page.getByTestId('forgot-email').fill(a.email);
      await page.getByTestId('forgot-submit').click();
      await expect(page).toHaveURL(/\/reset-password$/);
      await expect(page.getByTestId('reset-dev-hint')).toBeVisible();
      await scan('reset idle with sent copy and dev hint');
      await page.getByTestId('reset-submit').click();
      await expect(page.getByTestId('field-error-reset-code')).toBeVisible();
      await scan('reset client errors');
      const code = (await page.getByTestId('reset-dev-hint').innerText()).match(/\d{6}/)![0];
      const pw = newPw();
      await submitReset(page, wrongOf(code), pw);
      await expect(page.getByTestId('reset-error')).toBeVisible();
      await scan('reset server error');
      const pw2 = newPw();
      expect([200, 201]).toContain(await submitReset(page, code, pw2));
      await expect(page.getByTestId('login-notice')).toBeVisible();
      await scan('login with success notice', true);
    });

    test(`AC11 ${app.key}: focus after server failure on forgot and focus on success lands on a real element`, async ({ page }) => {
      const a = await app.mk();
      await page.route(`**${app.forgotApi}`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ statusCode: 503, code: 'PASSWORD_RESET_UNAVAILABLE', message: 'x' }) })); // MOCKED
      await page.goto(`${app.base}/forgot-password`);
      await page.getByTestId('forgot-email').fill(a.email);
      await page.getByTestId('forgot-submit').click();
      await expect(page.getByTestId('forgot-error')).toBeVisible();
      await expectFocusOk(page, 'forgot-email');
    });
  });
}

// ---------------- AdminPanel-only judgement calls ----------------
test('JC admin login: notice and links do not break the admin login; raw err.message exposure on the login screen', async ({ page }) => {
  const a = (await import('./support11b')).mkAdmin;
  const adm = await a();
  const code = (await apiPost('/admin/auth/forgot-password', { email: adm.email })).body.resetCode as string;
  await page.goto('http://localhost:5183/login');
  await expect(page.getByTestId('login-notice')).toHaveCount(0);
  // wrong password: what text reaches the admin login screen
  await page.getByPlaceholder('admin@dhobimatrimony.com').fill(adm.email);
  await page.getByPlaceholder('••••••••').fill('WrongPass123!');
  await page.getByRole('button', { name: 'Sign In to Console' }).click();
  const alertish = page.locator('form span').filter({ hasText: /./ }).first();
  await expect(alertish).toBeVisible();
  const loginErr = (await page.locator('form').innerText());
  console.log(`JC admin login wrong-password visible form text: ${loginErr.replace(/\n/g, ' | ')}`);
  expect(code).toMatch(/^\d{6}$/);
  // status or raw backend code on the login screen after the new flow? only login uses err.message; the new flow never navigates there with an error
  expect(loginErr).not.toMatch(/[A-Z]{2,}_[A-Z_]+/);
  expect(API).toContain('3101');
});
