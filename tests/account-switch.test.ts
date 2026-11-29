import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { USER_COOKIE, getAccount, saveIdentity, setAccountStatus, signInWithGoogle } from '../src/lib/accounts';
import { REMEMBER_COOKIE } from '../src/lib/account-sessions';
import { POST as login } from '../src/app/api/auth/login/route';
import { GET as accounts } from '../src/app/api/auth/accounts/route';
import { POST as switchAccount } from '../src/app/api/auth/switch/route';
import { POST as logout } from '../src/app/api/auth/logout/route';

const origin = 'https://asiko.example';
// A tiny cookie jar: what the browser would send back after each response.
function jar() {
  const cookies = new Map<string, string>();
  return {
    take(response: Response) { for (const line of response.headers.getSetCookie()) { const [pair] = line.split(';'); const at = pair.indexOf('='); const name = pair.slice(0, at), value = pair.slice(at + 1); if (value && !/Max-Age=0/i.test(line)) cookies.set(name, value); else cookies.delete(name); } },
    header() { return [...cookies].map(([name, value]) => `${name}=${value}`).join('; '); },
    get: (name: string) => cookies.get(name),
  };
}

test('several accounts in one browser: add, list, switch, sign out of one or all', async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_PRIVATE_PASSWORD: 'p'.repeat(40), ASKO_STORAGE_KEY: '6'.repeat(64),
    ASKO_DB_PATH: join(mkdtempSync(join(tmpdir(), 'asiko-switch-')), 'db.sqlite'), ASIKO_SUPER_ADMIN_EMAILS: '' });
  const make = (sub: string, email: string, username: string) => { const { account } = signInWithGoogle({ sub, email, name: username }); saveIdentity(account.id, { fullName: username.toUpperCase(), whatsapp: '081211112222', username, password: 'kunci1234' }); return getAccount(account.id)!; };
  const ani = make('s-1', 'ani@example.com', 'ani'), budi = make('s-2', 'budi@example.com', 'budi');
  const browser = jar();
  const signIn = async (username: string) => browser.take(await login(new Request(origin + '/api/auth/login', { method: 'POST', headers: { origin, cookie: browser.header() }, body: new URLSearchParams({ username, password: 'kunci1234', next: '/dashboard' }) })));
  const list = async () => (await accounts(new Request(origin + '/api/auth/accounts', { headers: { cookie: browser.header() } }))).json();

  await signIn('ani');
  await signIn('budi');
  let menu = await list();
  assert.equal(menu.current.username, 'budi', 'the account just added is the current one');
  assert.deepEqual(menu.others.map((p: { username: string }) => p.username), ['ani'], 'the earlier account is still signed in');
  assert.ok(!JSON.stringify(menu).includes(browser.get(USER_COOKIE)!), 'session tokens never reach the page');

  const switched = await switchAccount(new Request(origin + '/api/auth/switch', { method: 'POST', headers: { origin, cookie: browser.header(), 'content-type': 'application/json' }, body: JSON.stringify({ id: ani.id }) }));
  assert.equal(switched.status, 200);
  browser.take(switched);
  menu = await list();
  assert.equal(menu.current.username, 'ani');
  assert.equal((await switchAccount(new Request(origin + '/api/auth/switch', { method: 'POST', headers: { origin: 'https://evil.example', cookie: browser.header(), 'content-type': 'application/json' }, body: JSON.stringify({ id: budi.id }) }))).status, 403);
  assert.equal((await switchAccount(new Request(origin + '/api/auth/switch', { method: 'POST', headers: { origin, cookie: browser.header(), 'content-type': 'application/json' }, body: JSON.stringify({ id: 'someone-else' }) }))).status, 404, 'only accounts signed in here');

  setAccountStatus(budi.id, 'suspended');
  assert.equal((await list()).others.length, 0, 'a suspended account drops out of the menu');
  setAccountStatus(budi.id, 'active');
  // Suspending signs an account out everywhere, so Budi signs in again and Ani is switched back to.
  await signIn('budi');
  browser.take(await switchAccount(new Request(origin + '/api/auth/switch', { method: 'POST', headers: { origin, cookie: browser.header(), 'content-type': 'application/json' }, body: JSON.stringify({ id: ani.id }) })));
  assert.equal((await list()).current.username, 'ani');

  const one = await logout(new Request(origin + '/api/auth/logout', { method: 'POST', headers: { origin, cookie: browser.header() }, body: new URLSearchParams({}) }));
  assert.match(one.headers.get('location') ?? '', /\/dashboard$/, 'signing out of one account lands on the next one');
  browser.take(one);
  assert.equal((await list()).current.username, 'budi');
  const all = await logout(new Request(origin + '/api/auth/logout', { method: 'POST', headers: { origin, cookie: browser.header() }, body: new URLSearchParams({ scope: 'all' }) }));
  assert.match(all.headers.get('location') ?? '', /\/login\?keluar=1$/);
  browser.take(all);
  assert.equal(browser.get(USER_COOKIE), undefined);
  assert.equal(browser.get(REMEMBER_COOKIE), undefined);
});
