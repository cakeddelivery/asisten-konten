import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { priorityWaitDecision, PRIORITY_WAIT_MAX_MS } from '../src/lib/connector-machine-priority';
import { autoRetryView } from '../src/lib/production-scheduler';
import {
  BROWSER_POST_LEASE_MAX_MS, claimBrowserPost, enqueueDirectJob,
  extendBrowserPostLease, finishBrowserPost, listDirectJobs,
} from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';

const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-retry-stuck-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'test-password-that-is-long-enough-1234',
  });
  seedWorkspaceRow([DRAFT]);
  return dir;
}

test('superseded QC-regenerated post never masks the real post state (Sepatu 0 dari 3)', async t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.now();
  const due = now - 30 * 60_000;
  // Old QC-held video superseded by regenerate: media cleared, error
  // qc_regenerated, attempts 0, SAME due as its replacement.
  const oldId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  enqueueDirectJob(oldId, account, 'Sepatu flat elegan', due, 10, VIDEO, DRAFT, account, 'produk beda foto', 'main');
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE direct_job SET state='superseded', media=NULL WHERE id=?").run(oldId);
  db.prepare("INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)").run(oldId, 'qc_regenerated', 'produk beda foto');
  db.close();
  // A finished render job, so productionQueue reports the post state.
  const { createConnectorJob } = await import('../src/lib/connector-jobs');
  const render = createConnectorJob(DRAFT, 10, '720p', []);
  const db2 = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db2.prepare("UPDATE connector_job SET state='done', finished_at=? WHERE id=?").run(now, render.id);
  db2.close();
  // Replacement video, scheduled, one pre-Post failure already retried.
  const newId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  enqueueDirectJob(newId, account, 'Sepatu flat elegan', due, 10, VIDEO, DRAFT, account, undefined, 'main');
  const claim = claimBrowserPost([account], now, { verify: true })!;
  assert.equal(claim.id, newId, 'claim takes the replacement, never the superseded row');
  finishBrowserPost(newId, { ok: false, code: 'product_not_found', retry: false }, now, claim.leaseToken);

  const { productionQueue } = await import('../src/lib/production-scheduler');
  const item = productionQueue(now + 60_000).find(entry => entry.draftId === DRAFT)!;
  assert.equal(item.state, 'ready');
  assert.equal(item.reason, 'product_not_found', 'real error shown, not qc_regenerated');
  assert.equal(item.autoRetry?.attempt, 1, 'real attempt count, not superseded 0');
  assert.equal(item.autoRetry?.waiting, 'backoff');
  assert.equal(item.autoRetry?.nextAt, now + 5 * 60_000);
});

test('autoRetryView names why it waits: backoff, airtime, or connector', () => {
  const now = Date.parse('2026-12-19T03:38:00Z');
  assert.deepEqual(autoRetryView('post', 0, 3, { due: now - 3600_000, nextCheck: now + 300_000 }, now),
    { kind: 'post', attempt: 0, budget: 3, nextAt: now + 300_000, waiting: 'backoff' });
  assert.deepEqual(autoRetryView('post', 0, 3, { due: now + 3600_000, nextCheck: 0 }, now),
    { kind: 'post', attempt: 0, budget: 3, nextAt: now + 3600_000, waiting: 'due' });
  const stuck = autoRetryView('post', 0, 3, { due: now - 3600_000, nextCheck: 0 }, now);
  assert.equal(stuck.waiting, 'connector');
  assert.equal(stuck.sinceAt, now - 3600_000);
  // A schedule hand-over due in the future should claim NOW, not at due.
  assert.equal(autoRetryView('schedule', 2, 8, { due: now + 3600_000, nextCheck: 0 }, now).waiting, 'connector');
});

test('post lease heartbeat is capped so a hung upload cannot starve the account', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-19T02:00:00Z');
  const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  enqueueDirectJob(id, account, 'Jas hujan syari', now, 10, VIDEO, DRAFT, account);
  const claim = claimBrowserPost([account], now, { verify: true })!;
  for (let at = 10; at < 45; at += 10)
    assert.ok(extendBrowserPostLease(id, claim.leaseToken, now + at * 60_000), `heartbeat +${at}m`);
  const row = (listDirectJobs() as unknown as { id: string; next_check: number }[]).find(item => item.id === id)!;
  assert.ok(row.next_check <= now + BROWSER_POST_LEASE_MAX_MS, 'expiry never past the cap');
  assert.equal(extendBrowserPostLease(id, claim.leaseToken, now + BROWSER_POST_LEASE_MAX_MS + 1000), false,
    'heartbeat past the cap refused: lease expires, verify before repost');
  // After expiry the next claim sweeps it to review instead of the
  // account staying busy forever.
  claimBrowserPost([account], now + BROWSER_POST_LEASE_MAX_MS + 1000, { verify: true });
  const swept = (listDirectJobs() as unknown as { id: string; state: string; error_code: string | null }[])
    .find(item => item.id === id)!;
  assert.equal(swept.state, 'review');
  assert.equal(swept.error_code, 'browser_post_interrupted');
});

test('priority wait is bounded: ready-on-paper PC cannot starve VPS fallback', () => {
  const waits = new Map<string, number>();
  const now = Date.parse('2026-12-19T03:38:00Z');
  assert.equal(priorityWaitDecision(waits, 'post:VM-18-187-ubuntu', 'DESKTOP-TU2JAL8', now), true);
  assert.equal(priorityWaitDecision(waits, 'post:VM-18-187-ubuntu', 'DESKTOP-TU2JAL8', now + 60_000), true);
  assert.equal(priorityWaitDecision(waits, 'post:VM-18-187-ubuntu', 'DESKTOP-TU2JAL8', now + PRIORITY_WAIT_MAX_MS), false,
    'fallback claims after the bound');
  assert.equal(priorityWaitDecision(waits, 'post:VM-18-187-ubuntu', undefined, now), false);
  assert.equal(waits.size, 0, 'wait clock cleared');
});

test('maintenance waiting for the Flow scan no longer blocks posting claims', () => {
  const connector = read('connector/connector.mjs');
  const waitAt = connector.indexOf('if (cycle && !tabFreeSubset) await cycle.catch');
  const busyAt = connector.indexOf('maintenanceBusy = true;', waitAt);
  assert.ok(waitAt > 0 && busyAt > waitAt, 'busy set only after the scan wait');
  assert.match(connector, /!tabFreeSubset && \(isRendering\(\) \|\| isPosting\(\) \|\| isControlling\(\)\)/);
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
  const workspace = read('src/components/workspace.tsx');
  assert.match(workspace, /autoRetryWaitingText\(item\)/);
  const pcStatus = read('src/components/pc-status.tsx');
  assert.match(pcStatus, /menunggu connector mengambil postingnya/);
  assert.match(pcStatus, /diposting pada jam tayang/);
});
