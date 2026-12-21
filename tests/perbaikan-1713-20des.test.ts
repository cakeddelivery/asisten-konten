import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { claimBrowserPost, enqueueDirectJob, finishBrowserVerify, listDirectJobs, recordPostExpectation, sweepExpiredBrowserPosts } from '../src/lib/tiktok-direct-queue';
import { machineBriefActive } from '../src/lib/connector-machine-priority';
import { seedWorkspaceRow } from './seed-workspace';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-perbaikan-1713-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password' });
  seedWorkspaceRow([DRAFT]);
}
const account = browserAccountId('diana.livina');
const caption = 'Gamis Jasmine adem banget buat harian';
const proof = { url: 'https://www.tiktok.com/@diana.livina/video/1234567890', accountVerified: true,
  captionVerified: true, productVerified: true, aiLabelVerified: true };
const stateOf = (jobId: string) => (listDirectJobs() as unknown as { id: string; state: string }[]).find(r => r.id === jobId)?.state;

test('proof legacy tanpa ai_label_at/content_check_at bisa selesai dengan bukti lengkap', t => {
  env(t);
  const now = Date.parse('2026-12-20T07:41:00Z');
  enqueueDirectJob(id(1), account, caption, now - 3600_000, 10, VIDEO, DRAFT);
  recordPostExpectation(id(1), { username: 'diana.livina', productName: 'Gamis Jasmine' });
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE direct_job SET state='proof_pending', proof_only=1, ai_label_at=NULL, content_check_at=NULL, next_check=0 WHERE id=?").run(id(1));
  db.close();
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102, machine: 'VM-18-187-ubuntu' }) as unknown as
    { id: string; leaseToken: string; proofOnly?: boolean };
  assert.equal(claimed?.id, id(1)); assert.equal(claimed?.proofOnly, true);
  assert.equal(finishBrowserVerify(id(1), 'found_posted', proof.url, now + 60_000, claimed.leaseToken, proof), true);
  assert.equal(stateOf(id(1)), 'PUBLISH_COMPLETE');
});

test('proof parsial berulang tidak hard-stop dan tidak repost', t => {
  env(t);
  const now = Date.parse('2026-12-20T07:41:00Z');
  enqueueDirectJob(id(2), account, caption, now - 3600_000, 10, VIDEO, DRAFT);
  recordPostExpectation(id(2), { username: 'diana.livina', productName: 'Gamis Jasmine' });
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE direct_job SET state='proof_pending', proof_only=1, verify_attempts=9, next_check=0 WHERE id=?").run(id(2));
  db.close();
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102 }) as unknown as
    { id: string; leaseToken: string };
  assert.equal(claimed?.id, id(2), 'verify_attempts besar tidak mengunci proof');
  assert.equal(finishBrowserVerify(id(2), 'found_posted', proof.url, now + 60_000, claimed.leaseToken,
    { ...proof, productVerified: false }), true);
  assert.equal(stateOf(id(2)), 'proof_pending');
  const db2 = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const row = db2.prepare('SELECT verify_attempts FROM direct_job WHERE id=?').get(id(2)) as { verify_attempts: number };
  db2.close();
  assert.equal(row.verify_attempts, 0, 'progres parsial me-reset attempts');
});

test('proof connector lama tidak diklaim; release baru saja', t => {
  env(t);
  const now = Date.parse('2026-12-20T07:41:00Z');
  enqueueDirectJob(id(3), account, caption, now - 3600_000, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE direct_job SET state='proof_pending', proof_only=1, next_check=0 WHERE id=?").run(id(3));
  db.close();
  assert.equal(claimBrowserPost([account], now, { verify: true, connectorRelease: 2026121910 }), undefined);
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102 }) as unknown as { id: string };
  assert.equal(claimed?.id, id(3));
});

test('lease heartbeat hilang kedaluwarsa dini + cooldown mesin', t => {
  env(t);
  const now = Date.parse('2026-12-20T07:41:00Z');
  enqueueDirectJob(id(4), account, caption, now - 3600_000, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  // Ensure migration columns exist via a claim cycle first.
  db.close();
  const claimed = claimBrowserPost([account], now - 10 * 60_000, { verify: true, connectorRelease: 2026122102, machine: 'DESKTOP-TU2JAL8' }) as unknown as { id: string };
  assert.equal(claimed?.id, id(4));
  const db2 = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db2.prepare('UPDATE direct_job SET last_heartbeat_at=? WHERE id=?').run(now - 4 * 60_000, id(4));
  db2.close();
  sweepExpiredBrowserPosts(now);
  assert.equal(stateOf(id(4)), 'review');
  const db3 = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const row = db3.prepare('SELECT cooldown_machine, cooldown_until FROM direct_job WHERE id=?').get(id(4)) as
    { cooldown_machine: string; cooldown_until: number };
  db3.close();
  assert.equal(row.cooldown_machine, 'DESKTOP-TU2JAL8');
  assert.ok(row.cooldown_until > now);
});

test('mesin brief-lama tidak brief-aktif; routing claimant lama ada', () => {
  assert.equal(machineBriefActive({ machine: 'DESKTOP-TU2JAL8', fresh: true, release: 2026121910 } as never), false);
  assert.equal(machineBriefActive({ machine: 'VM-18-187-ubuntu', fresh: true, release: 2026122102 } as never), true);
  const route = read('src/app/api/connector/jobs/route.ts');
  assert.match(route, /outdatedClaimantWait/);
  assert.match(route, /connector_outdated/);
});

test('storyboard sweep anti-racun, unverified bounded, gate sebelum queued', () => {
  const store = read('src/lib/storyboard-store.ts');
  assert.match(store, /qc_attempts,0\) < \$\{STORYBOARD_QC_MAX_REGENERATIONS\}/);
  assert.match(store, /STORYBOARD_UNVERIFIED_MAX/);
  assert.match(store, /unverified_redraw/);
  assert.match(store, /owner === 'regenerate'/);
  const scheduler = read('src/lib/production-scheduler.ts');
  assert.ok(scheduler.indexOf('storyboardGateForDraft(draft.id);') < scheduler.indexOf('if (queued.has(draft.id)) continue;'),
    'gate storyboard jalan sebelum skip queued');
  const instrumentation = read('src/instrumentation.ts');
  assert.ok(instrumentation.indexOf('sweepBlockingStoryboards()') < instrumentation.indexOf('await runDirectWorker()'),
    'sweep sebelum direct worker');
});

test('Desktop supervisor exit 75 dua jalur + self-supervise + batas crash', () => {
  const connector = read('connector/connector.mjs');
  assert.equal((connector.match(/windowsSupervised \? 75 : 0/g) ?? []).length, 2);
  assert.match(connector, /ASKO_NO_SELF_SUPERVISE/);
  assert.match(connector, /start-connector\.ps1/);
  const ps1 = read('connector/tools/start-connector.ps1');
  assert.match(ps1, /\$crashes -ge 10/);
  assert.match(ps1, /TotalMinutes -gt 10/);
});

test('tick connector adil: delivery belum due dan post gagal tidak memblokir storyboard', () => {
  const worker = read('connector/connector-worker.mjs');
  assert.match(worker, /every\(entry => entry\.nextAt > Date\.now\(\)\)/);
  assert.match(worker, /post_failed.*post_unconfirmed.*verified_unknown/s);
  assert.match(worker, /connectorRelease: config\.connectorInfo\?\.\(\)\.release/);
});

test('versi connector dan brief naik sinkron', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
});

test('aturan berdiri audit langsung perbaiki tercatat', () => {
  const doc = read('docs/audit-perbaikan-otomatis.md');
  assert.match(doc, /langsung perbaiki/);
  assert.match(doc, /merge\/deploy tetap/);
});
