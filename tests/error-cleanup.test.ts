import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { GET, POST } from '../src/app/api/production/cleanup-errors/route';
import { USER_COOKIE, createUserSession, getAccount, saveIdentity, signInWithGoogle } from '../src/lib/accounts';
import { cleanupErrorDrafts, previewErrorCleanup } from '../src/lib/error-cleanup';
import { productionBlockers } from '../src/lib/production-health';
import { readPayload, writePayload } from '../src/lib/workspace-store';
import type { WorkspaceData } from '../src/lib/workspace-data';

const NOW = Date.parse('2026-12-17T03:00:00.000Z');
const origin = 'https://asiko.example';

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-error-cleanup-'));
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
  id: randomUUID(),
  caption: 'Caption ' + title,
  scheduledAt: new Date(NOW + minute * 60_000).toISOString(),
  tiktokAccountId: account,
  profileId: 'diana',
  brief: {
    title, persona: 'AFFILIATOR' as const, goal: 'Jualan', audience: 'Pembeli', tone: 'Santai',
    duration: '15' as const, resolution: '720p' as const, restrictions: 'Tidak ada',
    cadence: '3x sehari', cta: 'Keranjang kuning',
  },
});

function seed() {
  const renderErrors = Array.from({ length: 7 }, (_, i) => draft(`Render gagal ${i + 1}`, 'browser:versho_7', i + 1));
  const postErrors = Array.from({ length: 6 }, (_, i) => draft(`Caption gagal ${i + 1}`, 'browser:diana.livina', 20 + i));
  const healthy = draft('Sehat terjadwal', 'browser:diana.livina', 100);
  const posted = draft('Sudah tayang', 'browser:diana.livina', 101);
  const tiktokScheduled = draft('Terjadwal di TikTok', 'browser:diana.livina', 102);
  const qcHeld = draft('Ditahan QC', 'browser:diana.livina', 103);
  const activeRender = draft('Render aktif', 'browser:diana.livina', 104);
  const activePost = draft('Posting aktif', 'browser:diana.livina', 105);
  const preSpend = draft('Gagal sebelum kredit', 'browser:diana.livina', 106);
  const productId = randomUUID();
  const data: WorkspaceData = {
    profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' },
    profiles: [{
      id: 'diana', name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '',
      tiktokAccountId: 'browser:diana.livina',
    }],
    activeProfileId: 'diana',
    plan: 'BUSINESS',
    drafts: [...renderErrors, ...postErrors, healthy, posted, tiktokScheduled, qcHeld, activeRender, activePost, preSpend],
    products: [{
      id: productId, persona: 'AFFILIATOR', category: 'Fashion', name: 'Gamis', knowledge: 'Gamis adem',
      target: '', shopId: '', weight: 10, profileId: 'diana',
    }],
    productionProfiles: [
      { accountId: 'browser:versho_7', videosPerDay: 3, duration: '15', resolution: '720p', recommendedTimes: ['09:00'], enabled: true, autopilot: true },
      { accountId: 'browser:diana.livina', videosPerDay: 3, duration: '15', resolution: '720p', recommendedTimes: ['09:00', '15:00', '20:00'], enabled: true, autopilot: true },
    ],
  };
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.exec(`CREATE TABLE workspace(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL);
    CREATE TABLE connector_job(id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, duration INTEGER NOT NULL, resolution TEXT NOT NULL,
      profile_ids TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
      claim_expires INTEGER, credits_charged INTEGER, lease_token TEXT);
    CREATE TABLE connector_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL);
    CREATE TABLE direct_job(id TEXT PRIMARY KEY, account TEXT, caption TEXT, due INTEGER, duration REAL, state TEXT,
      media BLOB, publish_id TEXT, draft_id TEXT, open_id TEXT, business_profile_id TEXT, lease_token TEXT);
    CREATE TABLE direct_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL, log_id TEXT);
    CREATE TABLE browser_tiktok(account_id TEXT PRIMARY KEY, username TEXT NOT NULL, display_name TEXT,
      machine TEXT NOT NULL, profile_id TEXT NOT NULL, seen_at INTEGER NOT NULL);
    CREATE TABLE tiktok_active(id INTEGER PRIMARY KEY CHECK(id=1), open_id TEXT NOT NULL);
    CREATE TABLE tiktok_connection(open_id TEXT PRIMARY KEY, payload BLOB NOT NULL, connected_at INTEGER NOT NULL);`);
  db.prepare('INSERT INTO workspace VALUES(1,1,?)').run(writePayload(data));
  const render = db.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at,finished_at,credits_charged)
    VALUES(?,?,15,'720p','[]',?,?,?,?)`);
  const renderError = db.prepare('INSERT INTO connector_job_error VALUES(?,?)');
  const addRender = (draftId: string, state: string, code?: string, at = NOW) => {
    const id = randomUUID();
    render.run(id, draftId, state, at, at + 1000, code === 'render_interrupted' ? 45 : null);
    if (code) renderError.run(id, code);
    return id;
  };
  for (const item of renderErrors) addRender(item.id, 'failed', 'render_interrupted');
  for (const item of postErrors) addRender(item.id, 'done');
  addRender(healthy.id, 'queued');
  for (const item of [posted, tiktokScheduled, qcHeld, activePost]) addRender(item.id, 'done');
  addRender(activeRender.id, 'failed', 'render_interrupted', NOW - 10_000);
  addRender(activeRender.id, 'claimed', undefined, NOW);
  addRender(preSpend.id, 'failed', 'flow_unreachable');
  const post = db.prepare(`INSERT INTO direct_job(id,account,due,duration,state,draft_id,open_id,business_profile_id)
    VALUES(?,?,?,15,?,?,?,'diana')`);
  const postError = db.prepare('INSERT INTO direct_job_error VALUES(?,?,NULL)');
  const addPost = (item: ReturnType<typeof draft>, state: string, code?: string) => {
    const id = randomUUID();
    post.run(id, item.tiktokAccountId, NOW, state, item.id, item.tiktokAccountId);
    if (code) postError.run(id, code);
  };
  for (const item of postErrors) addPost(item, 'review', 'caption_not_set');
  addPost(posted, 'PUBLISH_COMPLETE');
  addPost(tiktokScheduled, 'TIKTOK_SCHEDULED');
  addPost(qcHeld, 'review', 'qc_failed');
  addPost(activePost, 'review', 'caption_not_set');
  addPost(activePost, 'posting');
  db.prepare('INSERT INTO browser_tiktok VALUES(?,?,?,?,?,?)')
    .run('browser:versho_7', 'versho_7', null, 'VM-18-187-ubuntu', 'vps-1', NOW - 25 * 3600_000);
  db.prepare('INSERT INTO browser_tiktok VALUES(?,?,?,?,?,?)')
    .run('browser:diana.livina', 'diana.livina', null, 'VM-18-187-ubuntu', 'vps-1', NOW);
  db.prepare('INSERT INTO tiktok_active VALUES(1,?)').run('browser:diana.livina');
  db.close();
  return { renderErrors, postErrors, healthy, posted, tiktokScheduled, qcHeld, activeRender, activePost, preSpend, productId };
}

function stored() {
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const row = db.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array };
  const counts = {
    connector: Number((db.prepare('SELECT COUNT(*) AS n FROM connector_job').get() as { n: number }).n),
    direct: Number((db.prepare('SELECT COUNT(*) AS n FROM direct_job').get() as { n: number }).n),
    browser: (db.prepare('SELECT account_id FROM browser_tiktok ORDER BY account_id').all() as { account_id: string }[])
      .map(item => item.account_id),
  };
  db.close();
  return { data: readPayload(row.payload), counts };
}

test('preview groups the 7 + 6 terminal errors per profile/account and protects healthy/active work', t => {
  env(t);
  const seeded = seed();
  const preview = previewErrorCleanup();
  assert.equal(preview.total, 13);
  assert.equal(preview.blockedTotal, 2);
  assert.deepEqual(preview.groups.map(group => [group.profileName, group.accountLabel, group.count, group.renderFailed, group.postFailed, group.blockedCount]), [
    ['Diana', '@diana.livina', 6, 0, 6, 2],
    ['Diana', '@versho_7', 7, 7, 0, 0],
  ]);
  const ids = preview.groups.flatMap(group => group.items.filter(item => !item.blocked).map(item => item.draftId));
  assert.deepEqual(new Set(ids), new Set([...seeded.renderErrors, ...seeded.postErrors].map(item => item.id)));
  assert.ok(preview.groups.every(group => group.items.every(item => item.title && item.accountLabel)));
});

test('cleanup requires confirmation, rejects stale lists atomically, then deletes only the 13 errors and stale foreign refs', t => {
  env(t);
  const seeded = seed();
  const preview = previewErrorCleanup();
  const ids = preview.groups.flatMap(group => group.items.filter(item => !item.blocked).map(item => item.draftId));
  assert.throws(() => cleanupErrorDrafts({ confirm: false, draftIds: ids, now: NOW }), /confirmation_required/);
  assert.throws(() => cleanupErrorDrafts({ confirm: true, draftIds: [...ids, seeded.healthy.id], now: NOW }), /stale_preview/);
  assert.equal(stored().data.drafts.length, 20, 'a stale list deletes nothing');

  const result = cleanupErrorDrafts({ confirm: true, draftIds: ids, now: NOW });
  assert.equal(result.deleted, 13);
  assert.equal(result.renderJobsDeleted, 13);
  assert.equal(result.postJobsDeleted, 6);
  assert.deepEqual(result.removedAccountRefs, ['browser:versho_7']);
  const after = stored();
  assert.deepEqual(new Set(after.data.drafts.map(item => item.id)), new Set([
    seeded.healthy, seeded.posted, seeded.tiktokScheduled, seeded.qcHeld,
    seeded.activeRender, seeded.activePost, seeded.preSpend,
  ].map(item => item.id)));
  assert.equal(after.data.products?.[0]?.id, seeded.productId, 'products stay');
  assert.equal(after.data.profiles?.[0]?.name, 'Diana', 'business profile stays');
  assert.deepEqual(after.data.productionProfiles?.map(item => item.accountId), ['browser:diana.livina']);
  assert.deepEqual(after.counts.browser, ['browser:diana.livina']);
  assert.equal(previewErrorCleanup().total, 0);
});

test('scoped cleanup deletes one profile/account group without touching the other', t => {
  env(t);
  seed();
  const preview = previewErrorCleanup({ profileId: 'diana', accountRef: 'browser:versho_7' });
  assert.equal(preview.total, 7);
  const ids = preview.groups[0].items.map(item => item.draftId);
  const result = cleanupErrorDrafts({
    confirm: true, draftIds: ids, now: NOW,
    scope: { profileId: 'diana', accountRef: 'browser:versho_7' },
  });
  assert.equal(result.deleted, 7);
  assert.equal(previewErrorCleanup().total, 6, 'the Diana posting errors remain for their own confirmation');
});

test('route is super-admin only and POST needs explicit confirmation', async t => {
  env(t);
  seed();
  const boss = signInWithGoogle({ sub: 'boss', email: 'boss@example.com' }).account;
  const user = signInWithGoogle({ sub: 'user', email: 'user@example.com' }).account;
  saveIdentity(user.id, { fullName: 'User Biasa', whatsapp: '081233334444', username: 'userbiasa', password: 'user12345' });
  const headers = (accountId: string) => ({
    cookie: `${USER_COOKIE}=${createUserSession(getAccount(accountId)!)}`,
    origin, 'content-type': 'application/json',
  });
  assert.equal((await GET(new Request(origin + '/api/production/cleanup-errors', { headers: headers(user.id) }))).status, 403);
  const previewResponse = await GET(new Request(origin + '/api/production/cleanup-errors', { headers: headers(boss.id) }));
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as { total: number; groups: { items: { draftId: string; blocked: boolean }[] }[] };
  assert.equal(preview.total, 13);
  const ids = preview.groups.flatMap(group => group.items.filter(item => !item.blocked).map(item => item.draftId));
  const post = (body: unknown) => POST(new Request(origin + '/api/production/cleanup-errors', {
    method: 'POST', headers: headers(boss.id), body: JSON.stringify(body),
  }));
  assert.equal((await post({ draftIds: ids })).status, 400);
  assert.equal((await post({ confirm: true, draftIds: ids, extra: true })).status, 400);
  const done = await post({ confirm: true, draftIds: ids });
  assert.equal(done.status, 200);
  assert.equal((await done.json() as { deleted: number }).deleted, 13);
});

test('production warnings split one business profile by TikTok account', () => {
  const list = productionBlockers({
    now: NOW, lastReportAt: NOW, credits: [100], scheduler: { lastRun: NOW, error: null },
    queue: [
      { draftId: 'a', scheduledAt: new Date(NOW - 1000).toISOString(), state: 'failed', reason: 'render_interrupted', retry: true, title: 'A', profileId: 'diana', profileName: 'Diana', account: '@versho_7', accountRef: 'browser:versho_7' },
      { draftId: 'b', scheduledAt: new Date(NOW - 1000).toISOString(), state: 'failed', reason: 'render_interrupted', retry: true, title: 'B', profileId: 'diana', profileName: 'Diana', account: '@diana.livina', accountRef: 'browser:diana.livina' },
    ],
  });
  assert.deepEqual(list.map(item => item.title), [
    'Profil Diana (@versho_7): 1 render gagal',
    'Profil Diana (@diana.livina): 1 render gagal',
  ]);
  assert.notEqual(list[0].key, list[1].key);
});
