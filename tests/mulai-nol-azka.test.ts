import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { USER_COOKIE, createUserSession, getAccount, saveIdentity, signInWithGoogle } from '../src/lib/accounts';
import { autoEnqueueScheduledDrafts, productionQueue } from '../src/lib/production-scheduler';
import { readPayload, writePayload } from '../src/lib/workspace-store';
import { workspaceSchema, type WorkspaceData } from '../src/lib/workspace-data';

// Mulai dari nol lane azka (keputusan Cak 2026-12-25): brief lama dibuang,
// storyboard Flow tidak lagi digambar/QC saat lane azka aktif, dan autopilot
// mengisi slot kosong dengan brief azka tanpa dobel.
const origin = 'https://asiko.example';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const productId = '22222222-2222-4222-8222-222222222222';
const product = {
  id: productId, persona: 'AFFILIATOR' as const, category: 'Fashion', name: 'Mukena Safwah',
  knowledge: 'Mukena rayon adem', target: '', shopId: '', weight: 10, profileId: 'diana',
};

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-mulai-nol-'));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; rmSync(dir, { recursive: true, force: true }); });
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: origin,
    ASKO_PRIVATE_PASSWORD: 'p'.repeat(40),
    ASKO_STORAGE_KEY: '2'.repeat(64),
    ASKO_DB_PATH: join(dir, 'db.sqlite'),
    ASIKO_SUPER_ADMIN_EMAILS: 'boss@example.com',
    ASIKO_AZKA_LANE: 'on',
  });
  delete process.env.ASIKO_AUTOPILOT_BATCH;
  delete process.env.ASIKO_AUTOPILOT_HORIZON_DAYS;
}

const draft = (title: string, at: number) => ({
  id: randomUUID(),
  caption: 'Caption ' + title,
  scheduledAt: new Date(at).toISOString(),
  tiktokAccountId: 'browser:diana.livina',
  profileId: 'diana',
  product,
  brief: {
    title, persona: 'AFFILIATOR' as const, goal: 'Jualan', audience: 'Pembeli', tone: 'Santai',
    duration: '15' as const, resolution: '720p' as const, restrictions: 'Tanpa harga',
    cadence: '5x sehari', cta: 'Keranjang kuning',
  },
});

function seed(drafts: ReturnType<typeof draft>[]) {
  const data = workspaceSchema.parse({
    profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' },
    profiles: [{
      id: 'diana', name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '',
      tiktokAccountId: 'browser:diana.livina', tiktokUsername: 'diana.livina',
    }],
    activeProfileId: 'diana',
    plan: 'BUSINESS',
    drafts,
    products: [product],
    productionProfiles: [{
      accountId: 'browser:diana.livina', businessProfileId: 'diana', tiktokUsername: 'diana.livina',
      videosPerDay: 5, duration: '15', resolution: '720p',
      recommendedTimes: ['07:00', '09:00', '12:30', '15:00', '20:00'], enabled: true, autopilot: true,
    }],
  }) as WorkspaceData;
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.exec(`CREATE TABLE workspace(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL);
    CREATE TABLE connector_job(id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, duration INTEGER NOT NULL, resolution TEXT NOT NULL,
      profile_ids TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
      claim_expires INTEGER, due_at INTEGER, credits_charged INTEGER, lease_token TEXT, lease_owner TEXT, render_machine TEXT);
    CREATE TABLE connector_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL);
    CREATE TABLE direct_job(id TEXT PRIMARY KEY, account TEXT, caption TEXT, due INTEGER, duration REAL, state TEXT,
      media BLOB, publish_id TEXT, draft_id TEXT, open_id TEXT, business_profile_id TEXT, lease_token TEXT,
      handed_at INTEGER, proof_at INTEGER, tiktok_url TEXT, posted_at INTEGER);
    CREATE TABLE direct_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL, log_id TEXT);
    CREATE TABLE asiko_storyboard_scene(id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, profile_id TEXT NOT NULL,
      scene_key TEXT NOT NULL, part TEXT NOT NULL, sort INTEGER NOT NULL, visual TEXT NOT NULL DEFAULT '',
      line TEXT NOT NULL DEFAULT '', hook TEXT, prompt TEXT NOT NULL, variant INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'queued', qc TEXT NOT NULL DEFAULT 'pending', qc_reason TEXT,
      owner TEXT NOT NULL DEFAULT 'pending', source TEXT, machine TEXT, release INTEGER, brief_version TEXT,
      error TEXT, mime TEXT, image BLOB, lease_token TEXT, claim_expires INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0, qc_attempts INTEGER NOT NULL DEFAULT 0,
      unverified_attempts INTEGER NOT NULL DEFAULT 0, qc_revival TEXT, due_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(draft_id, scene_key));`);
  db.prepare('INSERT INTO workspace VALUES(1,1,?)').run(writePayload(data));
  db.close();
  return data;
}

function db() { return new DatabaseSync(process.env.ASKO_DB_PATH!); }
function addConnector(draftId: string, state: string, extra: { code?: string; machine?: string } = {}) {
  const id = randomUUID();
  const handle = db();
  handle.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at,finished_at,claim_expires,render_machine,lease_owner)
    VALUES(?,?,15,'720p','[]',?,?,?,?,?,?)`)
    .run(id, draftId, state, Date.now(), state === 'done' || state === 'failed' ? Date.now() : null,
      state === 'claimed' || state === 'running' ? Date.now() + 600_000 : null,
      extra.machine ?? null, extra.machine ?? null);
  if (extra.code) handle.prepare('INSERT INTO connector_job_error VALUES(?,?)').run(id, extra.code);
  handle.close();
  return id;
}
function addDirect(draftId: string, state: string, extra: { code?: string; handedAt?: number; proofAt?: number; url?: string } = {}) {
  const id = randomUUID();
  const handle = db();
  handle.prepare(`INSERT INTO direct_job(id,account,due,duration,state,media,draft_id,open_id,business_profile_id,handed_at,proof_at,tiktok_url)
    VALUES(?,'browser:diana.livina',?,15,?,X'01',?,'browser:diana.livina','diana',?,?,?)`)
    .run(id, Date.now() + 3600_000, state, draftId, extra.handedAt ?? null, extra.proofAt ?? null, extra.url ?? null);
  if (extra.code) handle.prepare('INSERT INTO direct_job_error VALUES(?,?,NULL)').run(id, extra.code);
  handle.close();
  return id;
}
function addScene(draftId: string, state = 'queued', qc = 'pending') {
  const id = randomUUID();
  const handle = db();
  handle.prepare(`INSERT INTO asiko_storyboard_scene(id,draft_id,profile_id,scene_key,part,sort,prompt,state,qc,qc_reason,source,due_at,created_at,updated_at)
    VALUES(?,?,'diana','hook','Hook',0,'prompt lama',?,?,?,'flow',?,?,?)`)
    .run(id, draftId, state, qc, qc === 'fix' ? 'produk beda dengan foto' : null,
      Date.now() + 3600_000, Date.now() - 3600_000, Date.now() - 3600_000);
  handle.close();
  return id;
}
function scenesOf(draftId: string) {
  const handle = db();
  const rows = handle.prepare('SELECT state,qc,variant FROM asiko_storyboard_scene WHERE draft_id=?').all(draftId) as
    { state: string; qc: string; variant: number }[];
  handle.close();
  return rows.map(row => ({ ...row }));
}
function storedDraftIds() {
  const handle = db();
  const row = handle.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array };
  handle.close();
  return readPayload(row.payload).drafts.map(item => item.id);
}

test('lane azka: scheduler mengantre render tanpa membuat scene storyboard, queue tanpa alasan storyboard', async t => {
  env(t);
  const now = Date.now();
  const fresh = draft('Brief lama belum antre', now + 2 * 3600_000);
  const qcFix = draft('Brief lama scene QC fix', now + 3 * 3600_000);
  seed([fresh, qcFix]);
  const { addMedia } = await import('../src/lib/media');
  assert.ok('id' in addMedia('admin', { kind: 'product', profile: 'diana', target: productId, image: png }));
  addConnector(qcFix.id, 'queued');
  addScene(qcFix.id, 'ready', 'fix');

  assert.equal(autoEnqueueScheduledDrafts(now).created, 1, 'draft lama tetap masuk antre render azka');
  assert.deepEqual(scenesOf(fresh.id), [], 'gate storyboard tidak dipanggil: tidak ada scene baru dibuat');
  assert.deepEqual(scenesOf(qcFix.id), [{ state: 'ready', qc: 'fix', variant: 0 }],
    'scene QC fix lama tidak di-regenerate oleh scheduler saat azka on');

  const queue = productionQueue(now);
  for (const item of queue) {
    assert.ok(!String(item.reason ?? '').startsWith('storyboard'),
      `queue tidak menampilkan alasan storyboard (${item.draftId}: ${item.reason})`);
  }
  assert.deepEqual(scenesOf(qcFix.id), [{ state: 'ready', qc: 'fix', variant: 0 }],
    'queue view tidak memanggil gate (scene tidak berubah)');
  assert.deepEqual(scenesOf(fresh.id), [], 'queue view tidak membuat scene');
});

test('lane azka: action storyboard connector ditolak no_job azka_lane, scene tidak ter-claim', async t => {
  env(t);
  const legacy = draft('Brief lama storyboard', Date.now() + 2 * 3600_000);
  seed([legacy]);
  const sceneId = addScene(legacy.id, 'queued');
  const { POST } = await import('../src/app/api/connector/jobs/route');
  const headers = {
    authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64'),
    'content-type': 'application/json',
  };
  const call = async (body: unknown) => {
    const response = await POST(new Request(origin + '/api/connector/jobs', {
      method: 'POST', headers, body: JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  for (const body of [
    { action: 'claim_storyboard', machine: 'VM-TEST', capabilities: { accountSlots: 1 } },
    { action: 'heartbeat_storyboard', id: sceneId, leaseToken: 'token-lama' },
    { action: 'fail_storyboard', id: sceneId, code: 'flow_render_failed', leaseToken: 'token-lama' },
    { action: 'finish_storyboard', id: sceneId, image: 'A'.repeat(80), leaseToken: 'token-lama' },
  ]) {
    const result = await call(body);
    assert.equal(result.body.code, 'no_job', `${body.action} ditolak`);
    assert.equal(result.body.waiting, 'azka_lane', `${body.action} menyebut lane azka`);
  }
  assert.deepEqual(scenesOf(legacy.id), [{ state: 'queued', qc: 'pending', variant: 0 }],
    'scene lama tidak ter-claim/berubah');
});

test('purge mulai-dari-nol: preview per kategori, yang sehat/terbukti dilindungi, render azka aktif blocked', async t => {
  env(t);
  const now = Date.now();
  const belumAntre = draft('Lama belum antre', now + 2 * 3600_000);
  const antreRender = draft('Lama antre render', now + 3 * 3600_000);
  const renderGagal = draft('Lama render gagal', now + 4 * 3600_000);
  const postingGagal = draft('Lama posting gagal', now + 5 * 3600_000);
  const sehat = draft('Sehat terjadwal', now + 6 * 3600_000);
  const tiktokScheduled = draft('Terjadwal di TikTok', now + 7 * 3600_000);
  const tayang = draft('Sudah tayang', now + 8 * 3600_000);
  const proofPending = draft('Menunggu bukti', now + 9 * 3600_000);
  const posting = draft('Sedang posting', now + 10 * 3600_000);
  const renderAzka = draft('Sedang render azka', now + 11 * 3600_000);
  seed([belumAntre, antreRender, renderGagal, postingGagal, sehat, tiktokScheduled, tayang, proofPending, posting, renderAzka]);
  addConnector(antreRender.id, 'queued'); addScene(antreRender.id);
  addConnector(renderGagal.id, 'failed', { code: 'render_failed' }); addScene(renderGagal.id, 'ready', 'fix');
  addConnector(postingGagal.id, 'done'); addDirect(postingGagal.id, 'review', { code: 'caption_not_set' }); addScene(postingGagal.id, 'ready', 'pass');
  addConnector(sehat.id, 'done'); addDirect(sehat.id, 'scheduled');
  addConnector(tiktokScheduled.id, 'done'); addDirect(tiktokScheduled.id, 'TIKTOK_SCHEDULED', { handedAt: now });
  addConnector(tayang.id, 'done'); addDirect(tayang.id, 'PUBLISH_COMPLETE', { proofAt: now, url: 'https://www.tiktok.com/@diana.livina/video/123' });
  addConnector(proofPending.id, 'done'); addDirect(proofPending.id, 'proof_pending', { handedAt: now });
  addConnector(posting.id, 'done'); addDirect(posting.id, 'posting', { handedAt: now });
  addConnector(renderAzka.id, 'claimed', { machine: 'azka' }); addScene(renderAzka.id);

  const { previewLegacyPurge, purgeLegacyDrafts, LegacyPurgeError } = await import('../src/lib/legacy-purge');
  const preview = previewLegacyPurge();
  assert.equal(preview.total, 4, 'empat brief lama belum tayang bisa dihapus');
  assert.equal(preview.blockedTotal, 1, 'render azka aktif blocked');
  assert.equal(preview.protectedTotal, 5, 'sehat/terjadwal TikTok/tayang/proof/posting dilindungi');
  assert.deepEqual(preview.categories, {
    belum_antre: 1, antre_render: 1, render_gagal: 1, render_selesai_belum_tayang: 0, posting_gagal: 1,
  });
  assert.equal(preview.related.connectorJobs, 3);
  assert.equal(preview.related.directJobs, 1);
  assert.equal(preview.related.storyboardScenes, 3);
  const ids = preview.items.filter(item => !item.blocked).map(item => item.draftId);
  assert.deepEqual(new Set(ids), new Set([belumAntre, antreRender, renderGagal, postingGagal].map(item => item.id)));
  assert.equal(preview.items.find(item => item.draftId === renderAzka.id)?.blocked, true);

  // Tanpa confirm dan daftar basi (draft sehat ikut) tidak menghapus apa pun.
  assert.throws(() => purgeLegacyDrafts({ confirm: false, draftIds: ids }),
    (error: unknown) => error instanceof LegacyPurgeError && error.code === 'confirmation_required');
  assert.throws(() => purgeLegacyDrafts({ confirm: true, draftIds: [...ids, sehat.id] }),
    (error: unknown) => error instanceof LegacyPurgeError && error.code === 'stale_preview');
  assert.throws(() => purgeLegacyDrafts({ confirm: true, draftIds: [...ids, renderAzka.id] }),
    (error: unknown) => error instanceof LegacyPurgeError && error.code === 'stale_preview');
  assert.equal(storedDraftIds().length, 10, 'daftar basi tidak menghapus apa pun');

  const result = purgeLegacyDrafts({ confirm: true, draftIds: ids });
  assert.equal(result.deleted, 4);
  assert.equal(result.connectorJobsDeleted, 3);
  assert.equal(result.directJobsDeleted, 1);
  assert.equal(result.storyboardScenesDeleted, 3);
  assert.deepEqual(new Set(storedDraftIds()),
    new Set([sehat, tiktokScheduled, tayang, proofPending, posting, renderAzka].map(item => item.id)));
  const handle = db();
  const counts = {
    connector: Number((handle.prepare('SELECT COUNT(*) AS n FROM connector_job').get() as { n: number }).n),
    direct: Number((handle.prepare('SELECT COUNT(*) AS n FROM direct_job').get() as { n: number }).n),
    scenes: Number((handle.prepare('SELECT COUNT(*) AS n FROM asiko_storyboard_scene').get() as { n: number }).n),
    log: Number((handle.prepare('SELECT COUNT(*) AS n FROM legacy_purge_log').get() as { n: number }).n),
  };
  handle.close();
  assert.deepEqual(counts, { connector: 6, direct: 5, scenes: 1, log: 1 },
    'job/scene draft terhapus ikut hilang, yang dilindungi utuh, purge tercatat di log');

  // Idempoten: jalan kedua tidak menemukan yang bisa dihapus.
  const again = previewLegacyPurge();
  assert.equal(again.total, 0);
  assert.equal(again.blockedTotal, 1);
  assert.throws(() => purgeLegacyDrafts({ confirm: true, draftIds: ids }),
    (error: unknown) => error instanceof LegacyPurgeError && error.code === 'stale_preview');
});

test('route purge-legacy hanya super_admin, POST wajib confirm + draftIds preview', async t => {
  env(t);
  const legacy = draft('Brief lama route', Date.now() + 2 * 3600_000);
  seed([legacy]);
  const { GET, POST } = await import('../src/app/api/production/purge-legacy/route');
  const boss = signInWithGoogle({ sub: 'boss', email: 'boss@example.com' }).account;
  const user = signInWithGoogle({ sub: 'user', email: 'user@example.com' }).account;
  saveIdentity(user.id, { fullName: 'User Biasa', whatsapp: '081233334444', username: 'userbiasa', password: 'user12345' });
  const headers = (accountId: string) => ({
    cookie: `${USER_COOKIE}=${createUserSession(getAccount(accountId)!)}`,
    origin, 'content-type': 'application/json',
  });
  assert.equal((await GET(new Request(origin + '/api/production/purge-legacy', { headers: headers(user.id) }))).status, 403);
  const previewResponse = await GET(new Request(origin + '/api/production/purge-legacy', { headers: headers(boss.id) }));
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as { total: number; items: { draftId: string; blocked: boolean }[] };
  assert.equal(preview.total, 1);
  const ids = preview.items.filter(item => !item.blocked).map(item => item.draftId);
  const post = (body: unknown) => POST(new Request(origin + '/api/production/purge-legacy', {
    method: 'POST', headers: headers(boss.id), body: JSON.stringify(body),
  }));
  assert.equal((await post({ draftIds: ids })).status, 400, 'tanpa confirm ditolak');
  assert.equal((await post({ confirm: true, draftIds: ids, extra: true })).status, 400);
  const done = await post({ confirm: true, draftIds: ids });
  assert.equal(done.status, 200);
  assert.equal((await done.json() as { deleted: number }).deleted, 1);
  assert.deepEqual(storedDraftIds(), []);
});

test('sesudah purge autopilot mengisi dari nol: batch 25 horizon 30, slot tidak dobel', async t => {
  env(t);
  seed([]); // keadaan sesudah purge: tidak ada draft lama
  const { runAutopilot } = await import('../src/lib/autopilot');
  const noAi = async () => undefined;
  const now = Date.now();
  assert.equal(await runAutopilot(now, noAi), 25, 'putaran pertama mengisi batch 25');
  assert.equal(await runAutopilot(now, noAi), 25, 'putaran kedua mengisi 25 berikutnya');
  const handle = db();
  const row = handle.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array };
  handle.close();
  const data = readPayload(row.payload);
  assert.equal(data.drafts.length, 50);
  const slots = data.drafts.map(item => `${item.tiktokAccountId}:${item.scheduledAt}`);
  assert.equal(new Set(slots).size, 50, 'tidak ada slot dobel untuk akun yang sama');
  assert.ok(data.drafts.every(item => item.profileId === 'diana' && item.product?.id === productId
    && item.brief.title.includes('Mukena Safwah')), 'brief baru lane azka untuk Diana');
  const times = new Set(data.drafts.map(item =>
    new Date(Date.parse(item.scheduledAt!) + 7 * 3600_000).toISOString().slice(11, 16)));
  assert.ok([...times].every(time => ['07:00', '09:00', '12:30', '15:00', '20:00'].includes(time)),
    'slot Diana 5x sehari WIB');
});
