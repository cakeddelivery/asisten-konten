import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import {
  BROWSER_POST_LEASE_MAX_MS, claimBrowserPost, enqueueDirectJob,
  finishBrowserPost, finishBrowserVerify, listDirectJobs, sweepExpiredBrowserPosts,
} from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';

const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-posting-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'test-password',
  });
  seedWorkspaceRow([DRAFT]);
  return dir;
}
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

test('orphaned posting lease expires on the server clock without any claim (Mukena stuck)', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-19T03:53:00Z'); // 10.53 WIB
  enqueueDirectJob(id(1), account, 'Mukena Safwah Rayon Premium', now - 10 * 60_000, 10, VIDEO, DRAFT, account, undefined, 'main');
  enqueueDirectJob(id(2), account, 'Sepatu Flat Wanita Premium', now - 20 * 60_000, 10, VIDEO, DRAFT, account, undefined, 'main');
  // Mukena claimed first (earliest due is Sepatu, so claim Sepatu's slot
  // by due order instead: claim takes Sepatu; simulate Mukena orphan by
  // claiming, then never reporting — connector restarted for update).
  const claim = claimBrowserPost([account], now, { verify: true })!;
  assert.equal(claim.id, id(2));
  // No connector can claim (held/maintenance/Layar): only the server
  // sweep runs. Before the lease ends nothing changes.
  // Connector still heartbeating: lease stays alive before the cap.
  const dbHb = new DatabaseSync(process.env.ASKO_DB_PATH!);
  dbHb.prepare('UPDATE direct_job SET last_heartbeat_at=? WHERE id=?').run(now + 9 * 60_000, id(2));
  dbHb.close();
  assert.equal(sweepExpiredBrowserPosts(now + 10 * 60_000), 0);
  // Past the total lease cap the orphan expires even though heartbeats
  // kept pushing next_check forward.
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE direct_job SET next_check=? WHERE id=?').run(now + 90 * 60_000, id(2));
  db.close();
  assert.equal(sweepExpiredBrowserPosts(now + BROWSER_POST_LEASE_MAX_MS + 1), 1);
  const row = listDirectJobs().find(job => job.id === id(2))!;
  assert.equal(row.state, 'review');
  assert.equal(row.error_code, 'browser_post_interrupted');
  // The account is unblocked: the next due video claims at once, and the
  // orphan is verified against TikTok before any repost (anti-double).
  const next = claimBrowserPost([account], now + BROWSER_POST_LEASE_MAX_MS + 3 * 60_000, { verify: true })!;
  assert.equal(next.id, id(1), 'Mukena posts next, not stuck behind the orphan');
  finishBrowserPost(id(1), { ok: true, aiLabel: true, contentCheck: true },
    now + BROWSER_POST_LEASE_MAX_MS + 4 * 60_000, next.leaseToken);
  const verify = claimBrowserPost([account], now + BROWSER_POST_LEASE_MAX_MS + 5 * 60_000, { verify: true })!;
  assert.equal(verify.id, id(2));
  assert.equal('verify' in verify && verify.verify, true, 'orphan verified, never blind-reposted');
  finishBrowserVerify(id(2), 'absent', undefined, now + BROWSER_POST_LEASE_MAX_MS + 6 * 60_000, verify.leaseToken);
  const repost = claimBrowserPost([account], now + BROWSER_POST_LEASE_MAX_MS + 8 * 60_000, { verify: true });
  assert.equal(repost, undefined, 'proven absent but overdue past grace: skipped, manual retry only');
  assert.equal(listDirectJobs().find(job => job.id === id(2))!.state, 'skipped');
});

test('schedule hand-over claims in the gaps: due post, verify, then native schedule', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-19T04:44:00Z'); // 11.44 WIB
  enqueueDirectJob(id(3), account, 'Jas Hujan Gamis Syari', now + 8 * 3600_000, 10, VIDEO, DRAFT, account, undefined, 'main');
  const claim = claimBrowserPost([account], now, { verify: true })!;
  assert.equal(claim.id, id(3));
  assert.equal(claim.scheduleAt, Math.ceil((now + 8 * 3600_000) / 300_000) * 300_000, 'handed to TikTok scheduler ahead of airtime (5-minute step)');
});

test('posting is not held by resource guard or maintenance; scan/maintenance yield', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /postAccounts: \(\) => isControlling\(\) \|\| restartAfterUpdate \|\| updateInFlight \? \[\]/,
    'postAccounts ignores resourceHeld/maintenanceBusy');
  assert.match(connector, /shouldStop: \(\) => isPosting\(\) \|\| isRendering\(\)/,
    'maintenance yields between checks');
  assert.match(connector, /ASKO_SCAN_WINDOW_TIMEOUT_MS \|\| 240_000/, 'scan fits its 5-minute cadence');
  assert.match(connector, /scanProgress\?\.state === 'done' && !batchAuthUsers\) noteFlowAccounts/,
    'partial scan never marks accounts signed out');
  const maintenance = read('connector/maintenance.mjs');
  assert.match(maintenance, /shouldStop\(\)\) break/, 'maintenance stops between checks for production');
});

test('poster has an overall pre-Post deadline that retries automatically', async () => {
  const poster = await import('../connector/tiktok-poster.mjs' as string);
  assert.equal(poster.POST_DEADLINE_MS, 18 * 60_000);
  const page = { now: () => 1_000_000, deadlineAt: 999_999 };
  assert.throws(() => poster.checkPostDeadline(page, 'product'),
    (error: { message: string; retry?: boolean }) => error.message === 'post_timeout' && error.retry === true);
  const queue = read('src/lib/tiktok-direct-queue.ts');
  assert.match(queue, /'post_timeout'/, 'post_timeout is a pre-Post auto-retry code');
});

test('sweep runs on scheduler tick, connector report, and dashboard read; release bumped', () => {
  assert.match(read('src/instrumentation.ts'), /sweepExpiredBrowserPosts\(\)/);
  assert.match(read('src/app/api/connector/jobs/route.ts'), /sweepExpiredBrowserPosts\(\)/);
  assert.match(read('src/lib/production-scheduler.ts'), /sweepExpiredBrowserPosts\(now\)/);
  assert.match(read('src/components/pc-status.tsx'), /sudah ' \+ mins \+ ' menit/,
    'posting label says how long and what happens next');
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
});
