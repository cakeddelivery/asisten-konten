import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { POST, GET } from '../src/app/api/integrations/browser-session/route';
import { mintConnectorToken } from '../src/lib/connector-token';
import { listBrowserAccounts } from '../src/lib/browser-tiktok';
import { DatabaseSync } from 'node:sqlite';

const ORIGIN = 'https://asiko.example';

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-session-'));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; rmSync(dir, { recursive: true, force: true }); });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: ORIGIN, ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '3'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'owner-password-that-is-long-enough-123' });
  return { dir, db: process.env.ASKO_DB_PATH! };
}

const json = (path: string, body: unknown, headers: Record<string, string>) =>
  new Request(ORIGIN + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('a TikTok session from the extension is stored encrypted and becomes an account Asiko can post to', async t => {
  const { db } = env(t);
  const token = mintConnectorToken();
  const response = await POST(json('/api/integrations/browser-session', { kind: 'tiktok', sessionid: 'a'.repeat(40), handle: '@diana.livina', name: 'Diana' }, { authorization: 'Bearer ' + token }));
  assert.equal(response.status, 200);
  const data = await response.json() as { ok: boolean; account: string };
  assert.equal(data.ok, true);
  assert.equal(data.account, 'diana.livina');
  assert.deepEqual(listBrowserAccounts().map(a => [a.accountId, a.machine]), [['browser:diana.livina', 'extension']]);
  assert.equal(JSON.stringify(data).includes('a'.repeat(40)), false, 'the session never comes back in the response');
  // The session is stored encrypted: the raw cookie value is nowhere in the database file.
  const raw = readFileSync(db);
  assert.equal(raw.includes(Buffer.from('a'.repeat(40))), false, 'stored encrypted, not in plain text');
  const inspect = new DatabaseSync(db);
  try {
    const stored = inspect.prepare('SELECT payload FROM browser_session').get() as { payload: Uint8Array };
    assert.ok(stored.payload.length > 28);
  } finally { inspect.close(); }
});

test('a Google session is stored (never returned), and the list only names the accounts', async t => {
  env(t);
  const token = mintConnectorToken();
  const cookies = [{ name: 'SID', value: 'S'.repeat(60), domain: '.google.com', path: '/' }];
  const response = await POST(json('/api/integrations/browser-session', { kind: 'google', cookies }, { authorization: 'Bearer ' + token }));
  assert.equal(response.status, 200);
  const data = await response.json() as { ok: boolean; kind: string };
  assert.equal(data.kind, 'google');
  assert.equal(JSON.stringify(data).includes('S'.repeat(60)), false);
  const list = await GET(new Request(ORIGIN + '/api/integrations/browser-session', { headers: { authorization: 'Bearer ' + token } }));
  const listed = await list.json() as { sessions: { kind: string; account: string | null }[] };
  assert.deepEqual(listed.sessions.map(s => s.kind), ['google']);
  assert.equal(JSON.stringify(listed).includes('S'.repeat(60)), false, 'the list never shows a session');
});

test('the endpoint refuses bad input and callers without a token', async t => {
  env(t);
  const token = mintConnectorToken();
  const anonymous = await POST(json('/api/integrations/browser-session', { kind: 'tiktok', sessionid: 'a'.repeat(40) }, {}));
  assert.equal(anonymous.status, 401, 'only the owner, a super admin or a connector token');
  const wrong = await POST(json('/api/integrations/browser-session', { kind: 'tiktok', sessionid: 'short' }, { authorization: 'Bearer ' + token }));
  assert.equal(wrong.status, 400, 'a session id that is too short is refused');
  const noCookies = await POST(json('/api/integrations/browser-session', { kind: 'google', cookies: [] }, { authorization: 'Bearer ' + token }));
  assert.equal(noCookies.status, 400, 'a Google session without cookies is refused');
  const extra = await POST(json('/api/integrations/browser-session', { kind: 'tiktok', sessionid: 'a'.repeat(40), password: 'x' }, { authorization: 'Bearer ' + token }));
  assert.equal(extra.status, 400, 'unknown fields are refused');
  const listed = await GET(new Request(ORIGIN + '/api/integrations/browser-session'));
  assert.equal(listed.status, 401);
});