import assert from 'node:assert/strict';
import test from 'node:test';
import { POST as login } from '../src/app/api/auth/login/route';
import { POST as logout } from '../src/app/api/auth/logout/route';
import { GET as flowStatus } from '../src/app/api/flow/status/route';
import { proxy } from '../src/proxy';
import { SESSION_COOKIE, authorizedHeaders, createSession, credentialsMatch, denied, validSession } from '../src/lib/private-access';
import { SIGN_IN_LIMIT, SIGN_IN_NAME_LIMIT, clientAddress, safeNext } from '../src/lib/sign-in';

const origin = 'https://asko.example';
const password = 'a-very-long-owner-password-0123456789';
function privateEnv(t: { after: (fn: () => void) => void }, extra: Record<string, string> = {}) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_PRIVATE_PASSWORD: password,
    ASKO_STORAGE_KEY: '1'.repeat(64), ASKO_DB_PATH: '/tmp/asko-sign-in-test.sqlite', ...extra });
  delete process.env.ASKO_OWNER_USERNAME;
  Object.assign(process.env, extra);
}
const form = (fields: Record<string, string>, headers: Record<string, string> = { origin }) =>
  new Request(origin + '/api/auth/login', { method: 'POST', headers, body: new URLSearchParams(fields) });

test('the sign-in form opens the dashboard with a session cookie, and the cookie is accepted like the password', async t => {
  privateEnv(t);
  const response = await login(form({ username: 'owner', password, next: '/dashboard/settings' }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), origin + '/dashboard/settings');
  const cookie = response.headers.get('set-cookie') ?? '';
  assert.match(cookie, new RegExp('^' + SESSION_COOKIE + '='));
  assert.match(cookie, /HttpOnly/i); assert.match(cookie, /Secure/i); assert.match(cookie, /SameSite=lax/i);
  const value = cookie.split(';')[0];
  assert.equal(authorizedHeaders(new Headers({ cookie: value })), true, 'the browser is signed in');
  const status = await flowStatus(new Request(origin + '/api/flow/status', { headers: { cookie: value } }));
  assert.notEqual(status.status, 401, 'API routes accept the session too');
});

test('a wrong name or password goes back to the form, and repeated failures are blocked', async t => {
  privateEnv(t, { ASKO_OWNER_USERNAME: 'edy' });
  assert.equal(credentialsMatch('edy', password), true, 'the owner can choose the sign-in name');
  assert.equal(credentialsMatch('owner', password), false);
  const headers = { origin, 'x-forwarded-for': '203.0.113.9' };
  const wrong = await login(form({ username: 'edy', password: 'nope' }, headers));
  assert.equal(wrong.status, 303);
  assert.equal(new URL(wrong.headers.get('location')!).searchParams.get('error'), 'invalid');
  assert.equal(wrong.headers.get('set-cookie'), null, 'no session for a wrong password');
  for (let i = 1; i < SIGN_IN_LIMIT; i++) await login(form({ username: 'edy', password: 'nope' }, headers));
  const blocked = await login(form({ username: 'edy', password }, headers));
  assert.equal(new URL(blocked.headers.get('location')!).searchParams.get('error'), 'blocked', 'even the right password waits');
});

test('a faked X-Forwarded-For buys no extra guesses: the proxy-added address counts, and so does the account name', async t => {
  privateEnv(t, { ASKO_OWNER_USERNAME: 'tamu' });
  assert.equal(clientAddress(new Headers({ 'x-forwarded-for': '1.1.1.1, 198.51.100.7' })), '198.51.100.7', 'the entry the proxy added');
  assert.equal(clientAddress(new Headers({})), 'local');
  // The attacker sends a new fake address with every try; the proxy appends the real one.
  const wrong = (n: number) => login(form({ username: 'tamu', password: 'nope' }, { origin, 'x-forwarded-for': `10.0.${n}.1, 198.51.100.8` }));
  for (let i = 0; i < SIGN_IN_LIMIT; i++) await wrong(i);
  const blocked = await login(form({ username: 'tamu', password }, { origin, 'x-forwarded-for': '10.9.9.9, 198.51.100.8' }));
  assert.equal(new URL(blocked.headers.get('location')!).searchParams.get('error'), 'blocked');
  // Many real addresses (a botnet) against one name: the name itself is limited.
  for (let i = 0; i < SIGN_IN_NAME_LIMIT; i++) await login(form({ username: 'tamu', password: 'nope' }, { origin, 'x-forwarded-for': `192.0.2.${i}` }));
  const named = await login(form({ username: 'TAMU', password }, { origin, 'x-forwarded-for': '192.0.2.250' }));
  assert.equal(new URL(named.headers.get('location')!).searchParams.get('error'), 'blocked', 'the same name in other letters');
});

test('the form only works from AsKO itself and never redirects to another site', async t => {
  privateEnv(t);
  assert.equal((await login(form({ username: 'owner', password }, { origin: 'https://evil.example' }))).status, 403);
  assert.equal(safeNext('https://evil.example'), '/dashboard');
  assert.equal(safeNext('//evil.example'), '/dashboard');
  assert.equal(safeNext('/dashboard/settings'), '/dashboard/settings');
});

test('sessions expire, change with the password, and signing out removes the cookie', async t => {
  privateEnv(t);
  const session = createSession(Date.now())!;
  assert.equal(validSession(session), true);
  assert.equal(validSession(session, Date.now() + 31 * 24 * 3600_000), false, 'expired after 30 days');
  assert.equal(validSession(session.replace(/.$/, c => c === 'A' ? 'B' : 'A')), false, 'a forged signature is refused');
  process.env.ASKO_PRIVATE_PASSWORD = password + '-changed';
  assert.equal(validSession(session), false, 'changing the password signs every browser out');
  const out = await logout(new Request(origin + '/api/auth/logout', { method: 'POST', headers: { origin } }));
  assert.equal(out.status, 303);
  assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/i);
});

test('no browser password popup: a page sends the browser to /login, data requests get a plain 401', async t => {
  privateEnv(t);
  assert.equal(denied(401).headers.get('www-authenticate'), null);
  const page = proxy(new Request('http://172.18.0.1:3102/dashboard/settings'));
  assert.equal(page.status, 307);
  assert.equal(page.headers.get('location'), origin + '/login?next=%2Fdashboard%2Fsettings', 'built on the public origin');
  const data = proxy(new Request('http://172.18.0.1:3102/dashboard/workspace-data'));
  assert.equal(data.status, 401);
  // The connector keeps using its Basic credentials.
  const basic = 'Basic ' + Buffer.from('owner:' + password).toString('base64');
  assert.equal(authorizedHeaders(new Headers({ authorization: basic })), true);
});
