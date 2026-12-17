import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { GET, POST } from '../src/app/api/production/stale-tiktok-account/route';
import { USER_COOKIE, createUserSession, getAccount, saveIdentity, signInWithGoogle } from '../src/lib/accounts';
import { previewStaleTikTokAccounts, removeStaleTikTokAccount } from '../src/lib/stale-tiktok-account';
import { readPayload, writePayload } from '../src/lib/workspace-store';
import type { WorkspaceData } from '../src/lib/workspace-data';

const NOW = Date.parse('2026-12-17T03:00:00.000Z');
const origin = 'https://asiko.example';
const STALE = NOW - 25 * 3600_000;

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-stale-tiktok-'));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; rmSync(dir, { recursive: true, force: true }); });
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: origin,
    ASKO_PRIVATE_PASSWORD: 'p'.repeat(40),
    ASKO_STORAGE_KEY: '2'.repeat(64),
    ASKO_DB_PATH: join(dir, 'db.sqlite'),
    ASIKO_SUPER_ADMIN_EMAILS: 'boss@example.com',
  });
}

const draft = (title: string, account: string, minute: number) => ({
  id: randomUUID(), caption: 'Caption ' + title,
  scheduledAt: new Date(NOW + minute * 60_000).toISOString(),
  tiktokAccountId: account, profileId: 'diana',
  brief: {
    title, persona: 'AFFILIATOR' as const, goal: 'Jualan', audience: 'Pembeli', tone: 'Santai',
    duration: '15' as const, resolution: '720p' as const, restrictions: 'Tidak ada',
    cadence: '3x sehari', cta: 'Keranjang kuning',
  },
});

function seed() {
  const errorDraft = draft('Render gagal lama', 'browser:versho_7', 1);
  const healthy = draft('Sehat Diana', 'browser:diana.livina', 100);
  const productId = randomUUID();
  const data: WorkspaceData = {
    profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' },
    profiles: [
      { id: 'diana', name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', tiktokAccountId: 'browser:diana.livina' },
      { id: 'asiko', name: 'ASIKO', persona: 'SERVICE', category: 'Jasa', address: '', hours: '', tiktokAccountId: 'browser:versho_7' },
    ],
    activeProfileId: 'diana', plan: 'BUSINESS',
    drafts: [errorDraft, healthy],
    products: [{ id: productId, persona: 'AFFILIATOR', category: 'Fashion', name: 'Gamis', knowledge: 'Gamis adem', target: '', shopId: '', weight: 10, profileId: 'diana' }],
    productionProfiles: [
      { accountId: 'browser:versho_7', videosPerDay: 3, duration: '15', resolution: '720p', recommendedTimes: ['09:00'], enabled: true, autopilot: true },
      { accountId: 'browser:sundaracartoon_', videosPerDay: 1, duration: '15', resolution: '720p', recommendedTimes: ['09:00'], enabled: true, autopilot: true },
      { accountId: 'browser:diana.livina', videosPerDay: 3, duration: '15', resolution: '720p', recommendedTimes: ['09:00', '15:00', '20:00'], enabled: true, autopilot: true },
    ],
  };
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.exec(`CREATE TABLE workspace(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL);
    CREATE TABLE connector_job(id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, credits_charged INTEGER);
    CREATE TABLE connector_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL);
    CREATE TABLE direct_job(id TEXT PRIMARY KEY, account TEXT, due INTEGER, state TEXT, draft_id TEXT, open_id TEXT);
    CREATE TABLE direct_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL);
    CREATE TABLE browser_tiktok(account_id TEXT PRIMARY KEY, username TEXT NOT NULL, display_name TEXT, machine TEXT NOT NULL, profile_id TEXT NOT NULL, seen_at INTEGER NOT NULL);
    CREATE TABLE tiktok_active(id INTEGER PRIMARY KEY CHECK(id=1), open_id TEXT NOT NULL);
    CREATE TABLE tiktok_connection(open_id TEXT PRIMARY KEY, payload BLOB NOT NULL, connected_at INTEGER NOT NULL);`);
  db.prepare('INSERT INTO workspace VALUES(1,1,?)').run(writePayload(data));
  const jobId = randomUUID();
  db.prepare('INSERT INTO connector_job VALUES(?,?,?,?,?)').run(jobId, errorDraft.id, 'failed', NOW - 1000, 45);
  db.prepare('INSERT INTO connector_job_error VALUES(?,?)').run(jobId, 'render_interrupted');
  const browser = db.prepare('INSERT INTO browser_tiktok VALUES(?,?,?,?,?,?)');
  browser.run('browser:versho_7', 'versho_7', null, 'VM-18-187-ubuntu', 'vps-1', STALE);
  browser.run('browser:sundaracartoon_', 'sundaracartoon_', null, 'VM-18-187-ubuntu', 'vps-1', STALE);
  browser.run('browser:diana.livina', 'diana.livina', null, 'VM-18-187-ubuntu', 'vps-1', NOW);
  db.prepare('INSERT INTO tiktok_active VALUES(1,?)').run('browser:versho_7');
  db.close();
  return { errorDraft, healthy, productId };
}

function stored() {
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const row = db.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array };
  const browser = (db.prepare('SELECT account_id FROM browser_tiktok ORDER BY account_id').all() as { account_id: string }[]).map(r => r.account_id);
  const active = (db.prepare('SELECT open_id FROM tiktok_active WHERE id=1').get() as { open_id: string } | undefined)?.open_id;
  db.close();
  return { data: readPayload(row.payload), browser, active };
}

test('preview lists stale versho + sundaracartoon with impact, fresh Diana omitted', t => {
  env(t); seed();
  const preview = previewStaleTikTokAccounts({ now: NOW });
  assert.deepEqual(preview.map(p => [p.accountLabel, p.removable, p.autopilot]), [
    ['@versho_7', true, true],
    ['@sundaracartoon_', true, true],
  ]);
  assert.deepEqual(preview[0].linkedProfiles, ['ASIKO']);
  assert.equal(preview[0].errorDrafts, 1);
  assert.equal(preview[0].active, true);
});

test('removal needs confirmation, then clears production/Autopilot/link/row/active only for that account', t => {
  env(t); const seeded = seed();
  assert.throws(() => removeStaleTikTokAccount({ confirm: false, accountRef: 'browser:versho_7', now: NOW }), /confirmation_required/);
  const result = removeStaleTikTokAccount({ confirm: true, accountRef: 'browser:versho_7', now: NOW });
  assert.deepEqual([result.productionProfilesRemoved, result.profilesUnlinked, result.activeCleared], [1, 1, true]);
  const after = stored();
  assert.deepEqual(after.browser, ['browser:diana.livina', 'browser:sundaracartoon_']);
  assert.equal(after.active, undefined);
  assert.deepEqual(after.data.productionProfiles?.map(p => p.accountId), ['browser:sundaracartoon_', 'browser:diana.livina']);
  assert.equal(after.data.profiles?.find(p => p.id === 'asiko')?.tiktokAccountId, undefined);
  assert.equal(after.data.profiles?.find(p => p.id === 'diana')?.tiktokAccountId, 'browser:diana.livina');
  assert.equal(after.data.drafts.length, 2, 'drafts are not deleted');
  assert.equal(after.data.drafts.find(d => d.id === seeded.errorDraft.id)?.tiktokAccountId, undefined);
  assert.equal(after.data.drafts.find(d => d.id === seeded.healthy.id)?.tiktokAccountId, 'browser:diana.livina');
  assert.equal(after.data.products?.[0]?.id, seeded.productId, 'products stay');
  assert.deepEqual(previewStaleTikTokAccounts({ now: NOW }).map(p => p.accountLabel), ['@sundaracartoon_']);
  removeStaleTikTokAccount({ confirm: true, accountRef: 'browser:sundaracartoon_', now: NOW });
  assert.deepEqual(previewStaleTikTokAccounts({ now: NOW }), []);
  assert.deepEqual(stored().data.productionProfiles?.map(p => p.accountId), ['browser:diana.livina']);
});

test('healthy draft, active job, fresh sighting and OAuth each block with a per-account reason', t => {
  env(t); const seeded = seed();
  // Healthy scheduled draft on sundaracartoon_.
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const row = db.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array };
  const data = readPayload(row.payload);
  const healthyStale = draft('Sehat stale', 'browser:sundaracartoon_', 200);
  db.prepare('UPDATE workspace SET payload=? WHERE id=1').run(writePayload({ ...data, drafts: [...data.drafts, healthyStale] }));
  // Active render job for versho error draft.
  db.prepare('INSERT INTO connector_job VALUES(?,?,?,?,?)').run(randomUUID(), seeded.errorDraft.id, 'claimed', NOW, null);
  db.close();
  let preview = previewStaleTikTokAccounts({ now: NOW });
  assert.match(preview.find(p => p.username === 'sundaracartoon_')!.blockers.join(' '), /draft sehat/);
  assert.match(preview.find(p => p.username === 'versho_7')!.blockers.join(' '), /job render\/posting/);
  assert.throws(() => removeStaleTikTokAccount({ confirm: true, accountRef: 'browser:sundaracartoon_', now: NOW }), /blocked/);
  assert.throws(() => removeStaleTikTokAccount({ confirm: true, accountRef: 'browser:versho_7', now: NOW }), /blocked/);
  // OAuth same username blocks even when otherwise removable.
  preview = previewStaleTikTokAccounts({ now: NOW, oauthUsernames: ['versho_7'] });
  assert.match(preview.find(p => p.username === 'versho_7')!.blockers.join(' '), /OAuth/);
  // Fresh sighting: not a stale candidate at all.
  assert.equal(previewStaleTikTokAccounts({ now: STALE + 1000 }).length, 0);
});

test('route is super-admin only and POST needs explicit confirmation', async t => {
  env(t); seed();
  const boss = signInWithGoogle({ sub: 'boss', email: 'boss@example.com' }).account;
  const user = signInWithGoogle({ sub: 'user', email: 'user@example.com' }).account;
  saveIdentity(user.id, { fullName: 'User Biasa', whatsapp: '081233334444', username: 'userbiasa', password: 'user12345' });
  const headers = (accountId: string) => ({
    cookie: `${USER_COOKIE}=${createUserSession(getAccount(accountId)!)}`,
    origin, 'content-type': 'application/json',
  });
  assert.equal((await GET(new Request(origin + '/api/production/stale-tiktok-account', { headers: headers(user.id) }))).status, 403);
  const previewResponse = await GET(new Request(origin + '/api/production/stale-tiktok-account', { headers: headers(boss.id) }));
  assert.equal(previewResponse.status, 200);
  assert.equal(((await previewResponse.json()) as { accounts: unknown[] }).accounts.length, 2);
  const post = (body: unknown) => POST(new Request(origin + '/api/production/stale-tiktok-account', {
    method: 'POST', headers: headers(boss.id), body: JSON.stringify(body),
  }));
  assert.equal((await post({ accountRef: 'browser:versho_7' })).status, 400);
  assert.equal((await post({ confirm: true, accountRef: 'browser:versho_7', extra: true })).status, 400);
  const done = await post({ confirm: true, accountRef: 'browser:versho_7' });
  assert.equal(done.status, 200);
  assert.equal(((await done.json()) as { username: string }).username, 'versho_7');
});
