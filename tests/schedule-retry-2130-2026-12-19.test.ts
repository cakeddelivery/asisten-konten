import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { claimBrowserPost, enqueueDirectJob, finishBrowserPost, listDirectJobs, scheduleRetryDelayMs } from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-schedule-retry-2130-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password' });
  seedWorkspaceRow([DRAFT]);
}
const account = browserAccountId('diana.livina');

test('backoff schedule_date maks 5 menit, tidak diam 40-60 menit', () => {
  assert.equal(scheduleRetryDelayMs(1), 2 * 60_000);
  assert.ok(scheduleRetryDelayMs(8) <= 5 * 60_000);
});

test('revive v31 + clamp: schedule_date 21.14 claimable lagi 21.30, uncertain tidak', t => {
  env(t);
  const now = Date.parse('2026-12-19T14:30:00Z'); // 21.30 WIB
  const due = Date.parse('2026-12-20T02:00:00Z'); // Jas Hujan 20 Des 09.00 WIB
  enqueueDirectJob(id(1), account, 'jas hujan', due, 10, VIDEO, DRAFT);
  enqueueDirectJob(id(2), account, 'uncertain', due, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE direct_job SET next_check=?, schedule_attempts=6 WHERE id=?').run(now + 44 * 60_000, id(1));
  db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id(1), 'schedule_retry', 'tahap schedule_date');
  db.prepare("UPDATE direct_job SET state='review', next_check=0 WHERE id=?").run(id(2));
  db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id(2), 'publication_uncertain', null);
  db.exec('ALTER TABLE direct_job DROP COLUMN schedule_revive_v31');
  db.close();
  const claimed = claimBrowserPost([account], now, { verify: true });
  assert.ok(claimed && claimed.id === id(1), 'hand-over schedule_date diklaim sekarang');
  assert.ok(!('verify' in claimed && claimed.verify));
  const rows = listDirectJobs() as unknown as { id: string; state: string }[];
  assert.equal(rows.find(r => r.id === id(2))?.state, 'review', 'uncertain tetap review anti-dobel');
});

test('gagal schedule_date lagi: retry <=5 menit, label AI/pengecekan proof disimpan', t => {
  env(t);
  const now = Date.parse('2026-12-19T14:30:00Z');
  const due = Date.parse('2026-12-20T02:00:00Z');
  enqueueDirectJob(id(1), account, 'jas hujan', due, 10, VIDEO, DRAFT);
  const claimed = claimBrowserPost([account], now, { verify: true }) as unknown as { id: string; leaseToken: string };
  assert.ok(claimed?.leaseToken);
  assert.equal(finishBrowserPost(id(1), { ok: false, code: 'schedule_unavailable', step: 'schedule_date', aiLabel: true, contentCheck: true }, now, claimed.leaseToken), true);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const row = db.prepare('SELECT state,next_check,ai_label_at,content_check_at FROM direct_job WHERE id=?').get(id(1)) as
    { state: string; next_check: number; ai_label_at: number | null; content_check_at: number | null };
  db.close();
  assert.equal(row.state, 'scheduled');
  assert.ok(row.next_check - now <= 5 * 60_000, `retry ${row.next_check - now}ms`);
  assert.ok(row.ai_label_at && row.content_check_at, 'proof label AI + pengecekan konten disimpan');
});

test('poster finder adaptif + versi', () => {
  const poster = read('connector/tiktok-poster.mjs');
  assert.match(poster, /cursor === 'pointer'/);
  assert.match(poster, /data-e2e/);
  assert.match(poster, /schedule-retry|schedule_date/);
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/tiktok-direct-queue.ts'), /schedule_revive_v31/);
});

test('revive terikat release connector: budget habis hidup sekali, release lama tidak', t => {
  env(t);
  const now = Date.parse('2026-12-19T14:30:00Z');
  const due = Date.parse('2026-12-20T02:00:00Z');
  enqueueDirectJob(id(1), account, 'jas hujan', due, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE direct_job SET next_check=?, schedule_attempts=8, no_tiktok_schedule=1 WHERE id=?').run(now + 3600_000, id(1));
  db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id(1), 'schedule_unavailable', 'tahap schedule_date');
  db.close();
  assert.equal(claimBrowserPost([account], now, { verify: true, connectorRelease: 2026121909 }), undefined, 'release lama tidak mengonsumsi revive');
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122001 }) as unknown as { id: string; scheduleAt?: number };
  assert.ok(claimed && claimed.id === id(1) && claimed.scheduleAt, 'release baru revive + klaim hand-over');
});
