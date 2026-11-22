/* Fixtures for phase 1 story 11b. Real test API (3101, NODE_ENV=development) and test database only. */
import { randomInt, randomUUID } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import { db, newMember } from '../userweb/support';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const bcrypt = require('../../../Backend/node_modules/bcrypt');

export const ADMIN = 'http://localhost:5183';
export const USER = 'http://localhost:5190';
export const API = 'http://127.0.0.1:3101/api/v1';

export interface Acct { email: string; password: string }

export async function mkMember(): Promise<Acct> {
  const m = await newMember();
  return { email: m.email, password: m.password };
}

export async function mkAdmin(): Promise<Acct> {
  const email = `ui11badmin${Date.now().toString(36)}${randomInt(1000, 9999)}@example.test`;
  const password = 'AdminPass123!';
  const hash = await bcrypt.hash(password, 4);
  await db((c) => c.query(
    `insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'UI11b Admin',$2,$3,$4,'admin','active')`,
    [randomUUID(), email, hash, `6${randomInt(100000000, 999999999)}`],
  ));
  return { email, password };
}

export const newPw = () => `Np${randomInt(1e6, 9e6)}Zq${randomInt(10, 99)}`;
export const wrongOf = (c: string) => String((Number(c) + 1) % 1000000).padStart(6, '0');

export interface App {
  key: 'member' | 'admin';
  base: string;
  tokenKeys: string[];
  mk: () => Promise<Acct>;
  mkOther: () => Promise<Acct>;
  forgotApi: string;
  resetApi: string;
  loginApi: string;
}

export const APPS: App[] = [
  { key: 'member', base: USER, tokenKeys: ['user_access_token', 'user_refresh_token'], mk: mkMember, mkOther: mkAdmin, forgotApi: '/auth/forgot-password', resetApi: '/auth/reset-password', loginApi: '/auth/login' },
  { key: 'admin', base: ADMIN, tokenKeys: ['admin_access_token'], mk: mkAdmin, mkOther: mkMember, forgotApi: '/admin/auth/forgot-password', resetApi: '/admin/auth/reset-password', loginApi: '/admin/login' },
];

export async function apiPost(p: string, body: unknown, ip = `e2e-${randomUUID()}`) {
  const r = await fetch(`${API}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* raw */ }
  return { status: r.status, body: json, text, headers: r.headers };
}

/** Real login through the API: status only. */
export async function apiLoginStatus(app: App, a: Acct, password = a.password) {
  return (await apiPost(app.loginApi, { email: a.email, password })).status;
}

export interface Watch { reqs: Array<{ url: string; method: string; body: string | null }>; logs: string[]; errors: string[] }

export function watch(page: Page): Watch {
  const w: Watch = { reqs: [], logs: [], errors: [] };
  page.on('request', (r) => w.reqs.push({ url: r.url(), method: r.method(), body: r.postData() }));
  page.on('console', (m) => w.logs.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => w.errors.push(String(e)));
  return w;
}

export const apiReqs = (w: Watch, re: RegExp) => w.reqs.filter((r) => r.url.includes(':3101/') && re.test(r.url) && r.method === 'POST');
export const forgotReqs = (w: Watch) => apiReqs(w, /forgot-password$/);
export const resetReqs = (w: Watch) => apiReqs(w, /reset-password$/);

/** Everything the page keeps: storages, IndexedDB contents, cookies, the URL, history state. */
export async function dumpState(page: Page, context: BrowserContext): Promise<string> {
  const inPage = await page.evaluate(async () => {
    let idb = '';
    try {
      const dbs = await (indexedDB as any).databases();
      for (const d of dbs) {
        if (!d.name) continue;
        const open: IDBDatabase = await new Promise((res, rej) => { const q = indexedDB.open(d.name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
        for (const s of Array.from(open.objectStoreNames)) {
          const rows: unknown = await new Promise((res, rej) => { const q = open.transaction(s).objectStore(s).getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
          idb += JSON.stringify([d.name, s, rows]);
        }
        open.close();
      }
    } catch { /* none */ }
    return JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage }, idb, cookie: document.cookie, url: location.href, hist: history.state });
  });
  return inPage + JSON.stringify(await context.cookies());
}

/** The secrets must be in no dump, no console line, no URL and in no request body other than the reset POST. */
export function assertNoLeak(w: Watch, dumps: string[], secrets: string[], expectBodyOnlyOnReset = true) {
  const problems: string[] = [];
  for (const s of secrets) {
    dumps.forEach((d, i) => { if (d.includes(s)) problems.push(`dump ${i} contains a secret (${s.length} chars)`); });
    w.logs.forEach((l) => { if (l.includes(s)) problems.push(`console contains a secret: ${l.slice(0, 60)}`); });
    w.errors.forEach((l) => { if (l.includes(s)) problems.push('pageerror contains a secret'); });
    for (const r of w.reqs) {
      if (r.url.includes(s)) problems.push(`URL carries a secret: ${r.url.slice(0, 80)}`);
      const onReset = r.url.includes(':3101/') && /reset-password$/.test(r.url) && r.method === 'POST';
      if (r.body?.includes(s) && !(expectBodyOnlyOnReset && onReset)) problems.push(`body of ${r.method} ${r.url} carries a secret`);
    }
  }
  return problems;
}

export const BAD_VISIBLE = [/[A-Z]{2,}_[A-Z_]+/, /[{}]/, /^Error/, /\b[1-5]\d{2}\b/];
export function badIn(text: string): string[] {
  return BAD_VISIBLE.filter((re) => re.test(text)).map(String);
}

export async function noHScroll(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);
}

export async function focusInfo(page: Page) {
  return page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e) return { tag: 'NONE', id: '', w: 0, h: 0, visible: false };
    const r = e.getBoundingClientRect();
    const st = getComputedStyle(e);
    return { tag: e.tagName, id: e.id || e.getAttribute('data-testid') || '', w: r.width, h: r.height, visible: st.visibility !== 'hidden' && st.display !== 'none' };
  });
}
