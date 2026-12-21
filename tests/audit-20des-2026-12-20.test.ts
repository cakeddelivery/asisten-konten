import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { safeFailCode } from '../src/lib/connector-resources';
import { claimBrowserPost, enqueueDirectJob, finishBrowserPost, listDirectJobs } from '../src/lib/tiktok-direct-queue';
import { migrateResolutionDefault360, parseWorkspacePayload } from '../src/lib/workspace-data';
import { tiktokShopMissing } from '../src/lib/tiktok-shop';
import { seedWorkspaceRow } from './seed-workspace';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-audit-20des-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password' });
  seedWorkspaceRow([DRAFT]);
}
const account = browserAccountId('diana.livina');

test('ui_changed_schedule_date dikenal server, bukan browser_post_failed', () => {
  for (const code of ['ui_changed_schedule_date', 'ui_changed_schedule_time', 'ui_changed_schedule_option',
    'ui_changed_schedule_calendar', 'ui_changed_schedule_hour', 'ui_changed_schedule_minute', 'ui_changed_content_check'])
    assert.equal(safeFailCode(code, 'browser_post_failed'), code);
});

test('revive v32: schedule_date parkir no_tiktok_schedule hidup lagi, uncertain tidak', t => {
  env(t);
  const now = Date.parse('2026-12-20T01:30:00Z');
  const due = Date.parse('2026-12-20T08:00:00Z');
  enqueueDirectJob(id(1), account, 'jas hujan', due, 10, VIDEO, DRAFT);
  enqueueDirectJob(id(2), account, 'uncertain', due, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE direct_job SET no_tiktok_schedule=1, schedule_attempts=8, next_check=? WHERE id=?').run(now + 3600_000, id(1));
  db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id(1), 'browser_post_failed', 'tahap schedule_date');
  db.prepare("UPDATE direct_job SET state='review', next_check=0 WHERE id=?").run(id(2));
  db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id(2), 'publication_uncertain', null);
  db.exec('ALTER TABLE direct_job DROP COLUMN schedule_revive_v32');
  db.close();
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122001 }) as unknown as { id: string; scheduleAt?: number };
  assert.ok(claimed && claimed.id === id(1) && claimed.scheduleAt, 'hand-over native diklaim lagi');
  const rows = listDirectJobs() as unknown as { id: string; state: string }[];
  assert.equal(rows.find(r => r.id === id(2))?.state, 'review', 'uncertain tetap review anti-dobel');
});

test('budget hand-over habis: siklus baru 15 menit, bukan parkir sampai jam tayang', t => {
  env(t);
  const now = Date.parse('2026-12-20T01:30:00Z');
  const due = Date.parse('2026-12-20T08:00:00Z');
  enqueueDirectJob(id(1), account, 'jas hujan', due, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE direct_job SET schedule_attempts=7 WHERE id=?').run(id(1));
  db.close();
  const claimed = claimBrowserPost([account], now, { verify: true }) as unknown as { id: string; leaseToken: string };
  assert.ok(claimed?.leaseToken);
  assert.equal(finishBrowserPost(id(1), { ok: false, code: 'schedule_unavailable', step: 'schedule_date', aiLabel: true, contentCheck: true }, now, claimed.leaseToken), true);
  const db2 = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const row = db2.prepare('SELECT state,no_tiktok_schedule,schedule_attempts,next_check,ai_label_at,content_check_at FROM direct_job WHERE id=?').get(id(1)) as
    { state: string; no_tiktok_schedule: number; schedule_attempts: number; next_check: number; ai_label_at: number | null; content_check_at: number | null };
  db2.close();
  assert.equal(row.state, 'scheduled');
  assert.equal(row.no_tiktok_schedule, 0, 'native schedule tidak dimatikan permanen');
  assert.equal(row.schedule_attempts, 0, 'siklus budget baru');
  assert.ok(row.next_check - now <= 15 * 60_000, 'bergerak lagi <=15 menit');
  assert.ok(row.ai_label_at && row.content_check_at, 'proof label AI + pengecekan tetap');
});

test('migrasi 360p sekali: profil 720p turun, pilihan eksplisit sesudahnya dihormati', () => {
  const base = { profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' }, drafts: [],
    productionProfiles: [{ accountId: 'browser:diana.livina', videosPerDay: 3, duration: '10', resolution: '720p',
      recommendedTimes: ['09:00'], enabled: true }] };
  const migrated = parseWorkspacePayload(base);
  assert.equal(migrated.productionProfiles?.[0].resolution, '360p');
  assert.equal(migrated.resolutionDefault360Applied, true);
  const explicit = migrateResolutionDefault360({ ...migrated,
    productionProfiles: migrated.productionProfiles?.map(p => ({ ...p, resolution: '720p' as const })) });
  assert.equal(explicit.productionProfiles?.[0].resolution, '720p', '720p eksplisit sesudah migrasi tidak diturunkan lagi');
});

test('TikTok Shop missing menyebut env yang kurang tanpa nilai', t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  delete process.env.TIKTOK_SHOP_APP_KEY;
  delete process.env.TIKTOK_SHOP_APP_SECRET;
  process.env.TIKTOK_SHOP_REDIRECT_URI = 'http://example.test/callback';
  assert.deepEqual(tiktokShopMissing(), ['TIKTOK_SHOP_APP_KEY', 'TIKTOK_SHOP_APP_SECRET', 'TIKTOK_SHOP_REDIRECT_URI (harus https)']);
});

test('audit 20 Des: heartbeat ui-watch, scan hemat RAM, affiliate auto, gemini jujur, thumbnail proof, versi', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /uiWatchState = \{ at: new Date\(\)\.toISOString\(\), state: "deferred"/, 'ui-watch heartbeat saat ditunda');
  assert.match(connector, /batchSize: scanBatchSize\(totalmem\(\)\)/, 'bukti batch scan hemat RAM dilaporkan');
  assert.match(read('src/components/pc-status.tsx'), /hemat RAM: akun aktif \+/);
  assert.match(read('src/components/pc-status.tsx'), /pemantauan tiap menit melapor segar, ditunda saat/);
  assert.match(read('src/components/affiliate-panel.tsx'), /if \(!value\.code\)/, 'kode affiliate auto-ensure');
  assert.match(read('src/components/gemini-settings.tsx'), /loadError/, 'error baca Gemini bukan disconnected');
  assert.match(read('src/components/gemini-settings.tsx'), /Tersambung \(browser saja\)/);
  assert.match(read('src/app/api/connector/locate/route.ts'), /gemini_browser_mode/);
  assert.match(read('src/components/workspace.tsx'), /thumbnail 0,1 detik di awal video/);
  assert.match(read('src/components/character.tsx'), /Kosong = memakai ciri karakter aktif/);
  assert.match(read('src/components/branding-kit.tsx'), /model gambar tidak tersedia untuk key ini/);
  assert.match(read('src/lib/storyboard-store.ts'), /fallback composite approved by override is NOT a QC pass/);
  assert.match(read('src/lib/production-scheduler.ts'), /post\.hasMedia/, 'video siap menang atas job render gagal lama');
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
});

test('scan rotasi tidak terkunci akun gagal permanen; approve storyboard fix/fallback ditolak; cover proof', async () => {
  const { scanBatch } = await import('../connector/flow-scan-schedule.mjs') as unknown as { scanBatch: (a: unknown[], o: unknown) => number[] };
  const accounts = [
    { authUser: 1, account: 'a@x', creditsReadAt: null, scanAttemptedAt: '2026-12-20T01:00:00Z' },
    { authUser: 2, account: 'b@x', creditsReadAt: null, scanAttemptedAt: '2026-12-20T01:00:00Z' },
    { authUser: 3, account: 'c@x', creditsReadAt: '2026-12-19T01:00:00Z', scanAttemptedAt: '2026-12-19T01:00:00Z' }];
  assert.deepEqual(scanBatch(accounts, { batchSize: 2 }), [3, 1], 'akun ketiga maju, gagal permanen tidak mengunci rotasi');
  assert.match(read('src/lib/storyboard-store.ts'), /qc='pass' AND COALESCE\(source,''\)<>'server-fallback'/,
    'approve hanya QC pass, bukan fix/unverified/fallback');
  assert.match(read('connector/connector-worker.mjs'), /job\.cover && !cover\?\.bytes\?\.length/,
    'cover wajib gagal fetch = retry pre-Post, bukan posting tanpa cover');
  assert.match(read('connector/tiktok-poster.mjs'), /coverVerified/);
  assert.match(read('src/lib/tiktok-direct-queue.ts'), /ai_label_at=NULL, content_check_at=NULL, cover_at=NULL/,
    'proof lama dibersihkan saat claim baru');
  assert.match(read('src/components/studio-media.tsx'), /canonical queue status wins/);
});
