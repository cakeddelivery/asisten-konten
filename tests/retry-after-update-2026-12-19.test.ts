import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { claimBrowserPost, enqueueDirectJob, listDirectJobs } from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-retry-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password' });
  seedWorkspaceRow([DRAFT]);
}
const account = browserAccountId('diana.livina');

test('revive v30: overdue Sepatu + review schedule_date bergerak lagi, uncertain tidak', t => {
  env(t);
  const now = Date.parse('2026-12-19T12:22:00Z');
  enqueueDirectJob(id(1), account, 'sepatu', now - 3600_000, 10, VIDEO, DRAFT);
  enqueueDirectJob(id(2), account, 'mukena', now - 3600_000, 10, VIDEO, DRAFT);
  enqueueDirectJob(id(3), account, 'uncertain', now - 3600_000, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE direct_job SET next_check=?, attempts=3 WHERE id=?").run(now + 3600_000, id(1));
  db.prepare("INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)").run(id(1), 'schedule_unavailable', 'tahap schedule_date');
  db.prepare("UPDATE direct_job SET state='review', next_check=?, verify_attempts=6 WHERE id=?").run(now + 3600_000, id(2));
  db.prepare("INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)").run(id(2), 'ui_changed_schedule_date', 'tahap schedule_date');
  db.prepare("UPDATE direct_job SET state='review', next_check=0 WHERE id=?").run(id(3));
  db.prepare("INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)").run(id(3), 'publication_uncertain', null);
  db.exec('ALTER TABLE direct_job DROP COLUMN schedule_revive_v30');
  db.close();
  const claimed = claimBrowserPost([account], now, { verify: true });
  assert.ok(claimed && !('verify' in claimed && claimed.verify), 'overdue pre-Post diklaim, bukan verify');
  const rows = listDirectJobs() as unknown as { id: string; state: string }[];
  assert.equal(rows.find(r => r.id === id(2))?.state, 'scheduled', 'review schedule_date kembali antre');
  assert.equal(rows.find(r => r.id === id(3))?.state, 'review', 'uncertain tetap review anti-dobel');
});

test('poster: guard tombol utama, checked lengkap, bulan penuh, sweep popup', () => {
  const poster = read('connector/tiktok-poster.mjs');
  assert.doesNotMatch(poster, /@role='button'\]\[contains\(normalize-space\(\.\), 'Schedule'\)/);
  assert.match(poster, /aria-selected/);
  assert.ok(poster.includes("input[type="));
  assert.ok(poster.includes("dec|des)[a-z]*"));
  assert.match(poster, /sweepPopups\(page, 1\)/);
  assert.equal(read('connector/VERSION').trim(), '2026121910');
  assert.match(read('src/lib/tiktok-direct-queue.ts'), /schedule_revive_v30/);
});
