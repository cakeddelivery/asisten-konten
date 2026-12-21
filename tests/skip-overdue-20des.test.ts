import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { claimBrowserPost, enqueueDirectJob, finishBrowserVerify, listDirectJobs, retryPost, skipOverdueDirectJobs } from '../src/lib/tiktok-direct-queue';
import { claimConnectorJob, ensureScheduledConnectorJob, listConnectorJobs, retrySkippedConnectorJob, skipOverdueConnectorJobs } from '../src/lib/connector-jobs';
import { OVERDUE_GRACE_MS, isOverdue } from '../src/lib/overdue-skip';
import { seedWorkspaceRow } from './seed-workspace';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-skip-overdue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password' });
  seedWorkspaceRow([DRAFT]);
}
const account = browserAccountId('diana.livina');
const stateOf = (jobId: string) => (listDirectJobs() as unknown as { id: string; state: string }[]).find(r => r.id === jobId)?.state;

test('post terlewat lewat grace di-skip, tidak diklaim lagi; retry manual owner menghidupkan', t => {
  env(t);
  const now = Date.parse('2026-12-20T12:30:00Z');
  enqueueDirectJob(id(1), account, 'Sepatu caption', now - 10 * 3600_000, 10, VIDEO, DRAFT);
  assert.equal(skipOverdueDirectJobs(now), 1);
  assert.equal(stateOf(id(1)), 'skipped');
  assert.equal(claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102 }), undefined);
  // Manual owner retry saja yang menghidupkan.
  assert.equal(retryPost(DRAFT, now), true);
  assert.equal(stateOf(id(1)), 'scheduled');
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102 }) as unknown as { id: string };
  assert.equal(claimed?.id, id(1));
});

test('post di dalam grace tetap diklaim tepat waktu', t => {
  env(t);
  const now = Date.parse('2026-12-20T12:30:00Z');
  enqueueDirectJob(id(2), account, 'Slot baru caption', now - 10 * 60_000, 10, VIDEO, DRAFT);
  assert.equal(isOverdue(now - OVERDUE_GRACE_MS + 1, now), false);
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102 }) as unknown as { id: string };
  assert.equal(claimed?.id, id(2));
});

test('proof_pending tidak di-skip sebelum deadline 24 jam, sesudahnya proof_unverified tanpa repost', t => {
  env(t);
  const now = Date.parse('2026-12-20T12:30:00Z');
  enqueueDirectJob(id(3), account, 'Jas Hujan caption', now - 10 * 3600_000, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE direct_job SET state='proof_pending', proof_only=1, next_check=0 WHERE id=?").run(id(3));
  db.close();
  assert.equal(skipOverdueDirectJobs(now), 0, 'proof 10 jam masih dikejar');
  assert.equal(stateOf(id(3)), 'proof_pending');
  assert.equal(skipOverdueDirectJobs(now + 15 * 3600_000), 1);
  assert.equal(stateOf(id(3)), 'skipped');
  // Retry manual masuk verify dulu, bukan posting buta.
  assert.equal(retryPost(DRAFT, now + 15 * 3600_000), true);
  assert.equal(stateOf(id(3)), 'proof_pending');
});

test('absent terbukti tapi terlewat: skipped, bukan repost', t => {
  env(t);
  const now = Date.parse('2026-12-20T12:30:00Z');
  enqueueDirectJob(id(4), account, 'Gamis caption', now - 2 * 3600_000, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE direct_job SET state='review', next_check=0 WHERE id=?").run(id(4));
  db.prepare("INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)").run(id(4), 'publication_uncertain', null);
  db.close();
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102 }) as unknown as
    { id: string; leaseToken: string; verify?: boolean };
  assert.equal(claimed?.id, id(4)); assert.equal(claimed?.verify, true);
  assert.equal(finishBrowserVerify(id(4), 'absent', undefined, now + 60_000, claimed.leaseToken), true);
  assert.equal(stateOf(id(4)), 'skipped');
});

test('render terlewat di-skip dan tidak diklaim; slot baru jalan; retry manual render menghidupkan', t => {
  env(t);
  const now = Date.parse('2026-12-20T12:30:00Z');
  ensureScheduledConnectorJob(DRAFT, 10, '360p', [], now - 5 * 3600_000);
  assert.equal(skipOverdueConnectorJobs(now), 1);
  assert.equal(listConnectorJobs(10)[0]?.state, 'skipped');
  assert.equal(claimConnectorJob(now), undefined);
  // Ensure tidak membuat ulang job skipped (anti loop scheduler).
  ensureScheduledConnectorJob(DRAFT, 10, '360p', [], now - 5 * 3600_000);
  assert.equal(listConnectorJobs(10).length, 1);
  assert.equal(retrySkippedConnectorJob(DRAFT, now), true);
  assert.equal(claimConnectorJob(now)?.draftId, DRAFT);
});

test('scheduler/storyboard/autopilot: terlewat tidak digeser, fokus konten baru brief terkunci', () => {
  const scheduler = read('src/lib/production-scheduler.ts');
  assert.match(scheduler, /isOverdue\(Date\.parse\(draft\.scheduledAt\), now\)\) continue/);
  assert.doesNotMatch(scheduler, /moved to the next recommended slot/);
  assert.match(scheduler, /state: 'skipped'/);
  const storyboard = read('src/lib/storyboard-store.ts');
  assert.match(storyboard, /due_at IS NULL OR due_at>=/);
  const queue = read('src/lib/tiktok-direct-queue.ts');
  assert.doesNotMatch(queue, /forever, until it posts/);
  assert.match(queue, /skipOverdueDirectJobs/);
  // Brief terkunci konten baru tidak dilonggarkan.
  assert.match(read('src/lib/connector-brief.ts'), /storyboard-window-21des-v37/);
  assert.match(read('connector/brief-version.mjs'), /2026122102/);
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  const pc = read('src/components/pc-status.tsx');
  assert.match(pc, /Dilewati \(terlewat\)/);
});

test('bukti live 19.36: saldo aktif segar 50 tampil siap render walau accounts basi/scan jalan', async () => {
  const { flowCreditSummary } = await import('../src/lib/flow-credit-summary');
  const now = Date.parse('2026-12-20T12:36:00Z');
  const summary = flowCreditSummary([{
    fresh: true, account: 'aktif@example.com', credits: 50,
    creditsReadAt: new Date(now - 2 * 60_000).toISOString(), scanState: 'scanning',
    accounts: [{ account: 'aktif@example.com', credits: null, creditsReadAt: null, scanState: 'credits_unreadable' },
      { account: 'lain@example.com', credits: null, creditsReadAt: null }],
  }], now);
  assert.equal(summary.readyCredit, 1);
  assert.equal(summary.freshCreditsTotal, 50);
});

test('bukti live 19.36: storyboard slot terdekat (20.00) sebelum Senin, Beranda=Jadwal skipped', () => {
  assert.match(read('src/lib/storyboard-store.ts'), /ORDER BY COALESCE\(MIN\(due_at\)/);
  assert.match(read('src/components/workspace.tsx'), /item\.state==='skipped'/);
  assert.match(read('src/components/workspace.tsx'), /tidak di-retry sistem/);
});
