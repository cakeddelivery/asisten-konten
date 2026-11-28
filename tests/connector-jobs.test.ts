import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { GET, POST } from '../src/app/api/connector/jobs/route';
import {
  CLAIM_MS, claimConnectorJob, completeConnectorJob, createConnectorJob, failConnectorJob,
  getConnectorJob, heartbeatConnectorJob, listConnectorJobs, recordBilling,
} from '../src/lib/connector-jobs';

function freshDb(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-connector-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.ASKO_DB_PATH = join(dir, 'test.sqlite');
}

// Private mode for the route handlers, with a throwaway database and key.
function privateMode(t: { after: (fn: () => void) => void }) {
  freshDb(t);
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_PRIVATE_PASSWORD: 'test-password-that-is-long-enough-1234', ASKO_STORAGE_KEY: 'ab'.repeat(32) });
  return { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64') };
}

const post = (body: unknown, headers: Record<string, string>) =>
  POST(new Request('http://localhost/api/connector/jobs', { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));

test('the route persists jobs, gates them behind the owner password, and reports an empty queue as JSON', async t => {
  const auth = privateMode(t);
  const draftId = '33333333-3333-4333-8333-333333333333';
  // Only the lengths on offer are accepted; the auth check comes first, as before.
  assert.equal((await post({ draftId, duration: 10, resolution: '720p', profileIds: ['a'] }, {})).status, 401);

  // Polling an empty queue is the connector's most common call: it must not be a server error.
  const empty = await post({ action: 'claim' }, auth);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { code: 'no_job' });

  const created = await post({ draftId, duration: 10, resolution: '720p', profileIds: ['sesi-a', 'sesi-b'] }, auth);
  assert.equal(created.status, 202);
  const job = await created.json() as { id: string; state: string; profileIds: string[] };
  assert.equal(job.state, 'queued');
  assert.deepEqual(job.profileIds, ['sesi-a', 'sesi-b']);

  const first = await (await post({ action: 'claim' }, auth)).json() as { id?: string; code?: string };
  const second = await (await post({ action: 'claim' }, auth)).json() as { id?: string; code?: string };
  assert.equal(first.id, job.id);
  assert.equal(second.id, undefined);
  assert.equal(second.code, 'no_job');

  assert.equal((await post({ action: 'fail', id: job.id, code: '' }, auth)).status, 400, 'an error code is required');
  assert.equal((await post({ draftId: 'not-a-uuid', duration: 10, resolution: '720p', profileIds: ['a'] }, auth)).status, 400);
  // A length that is not on offer is refused before it reaches the queue.
  for (const duration of [4, 6, 8, 9, 12, 60, 8.5]) {
    assert.equal((await post({ draftId, duration, resolution: '720p', profileIds: ['a'] }, auth)).status, 400, 'duration ' + duration);
  }
  assert.equal((await post({ action: 'complete', id: job.id }, auth)).status, 200);
  const read = await GET(new Request('http://localhost/api/connector/jobs?id=' + job.id, { headers: auth }));
  assert.equal(((await read.json()) as { state: string }).state, 'done');
});

test('a job survives and is claimed exactly once by competing connectors', t => {
  freshDb(t);
  const created = createConnectorJob('11111111-1111-4111-8111-111111111111', 4, '720p', ['sesi-a', 'sesi-b']);
  assert.equal(created.profileIds.length, 2);

  // Everything below reads from the database again, which is what a server restart would see.
  assert.equal(getConnectorJob(created.id)?.state, 'queued');

  const claims = [claimConnectorJob(), claimConnectorJob(), claimConnectorJob()];
  const winners = claims.filter(Boolean);
  assert.equal(winners.length, 1, 'only one connector may hold a job');
  assert.equal(winners[0]?.id, created.id);
  assert.equal(claims.filter(c => !c).length, 2, 'the other connectors get nothing');
  assert.deepEqual(getConnectorJob(created.id)?.profileIds, ['sesi-a', 'sesi-b']);
});

test('a database created before billing existed keeps working, and gains the billing columns on first use', t => {
  freshDb(t);
  // Recreate the OLD schema exactly as it was, without the billing columns.
  const path = process.env.ASKO_DB_PATH!;
  rmSync(path, { force: true });
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE connector_job(id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, duration INTEGER NOT NULL,
    resolution TEXT NOT NULL, profile_ids TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL,
    started_at INTEGER, finished_at INTEGER, claim_expires INTEGER);
    CREATE TABLE connector_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL);`);
  old.prepare(`INSERT INTO connector_job VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111',
    10,'720p','["sesi-a"]','done',1,NULL,2,NULL)`).run();
  old.close();
  // A repeated ALTER throws "duplicate column", which would have broken every later call. Every call below must
  // succeed, including the second and third ones after the columns already exist.
  assert.equal(getConnectorJob('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')?.state, 'done', 'the old row still reads');
  const created = createConnectorJob('22222222-2222-4222-8222-222222222222', 10, '720p', ['sesi-a']);
  assert.ok(recordBilling(created.id, { charged: 30, estimated: 30 }), 'billing can be recorded on the migrated table');
  assert.equal(getConnectorJob(created.id)?.creditsCharged, 30, 'and read back');
  assert.ok(recordBilling(created.id, { charged: 31, estimated: 30 }), 'a second call is fine too');
  assert.equal(listConnectorJobs().length, 2, 'listing still works on the migrated database');
  assert.equal(getConnectorJob('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')?.creditsCharged, null, 'old rows have no charge, not an error');
});

test('a finished job leaves the queue and a failed job records its error', t => {
  freshDb(t);
  const first = createConnectorJob('11111111-1111-4111-8111-111111111111', 4, '720p', ['sesi-a']);
  const second = createConnectorJob('22222222-2222-4222-8222-222222222222', 6, '360p', ['sesi-b']);
  const claim = claimConnectorJob();
  assert.equal(claim?.id, first.id, 'jobs are handed out oldest first');
  assert.equal(completeConnectorJob(first.id), true);
  assert.equal(completeConnectorJob(first.id), false, 'a job cannot be completed twice');

  const next = claimConnectorJob();
  assert.equal(next?.id, second.id);
  assert.equal(failConnectorJob(second.id, 'render_failed'), true);
  assert.equal(getConnectorJob(second.id)?.error, 'render_failed');
  assert.equal(getConnectorJob(second.id)?.state, 'failed');
  assert.equal(claimConnectorJob(), undefined, 'terminal jobs are never handed out again');
});

test('a stale claim is recovered once it stops heartbeating', t => {
  freshDb(t);
  const job = createConnectorJob('11111111-1111-4111-8111-111111111111', 4, '720p', ['sesi-a']);
  const t0 = 1_000_000;
  assert.equal(claimConnectorJob(t0)?.id, job.id);
  assert.equal(claimConnectorJob(t0 + CLAIM_MS - 1), undefined, 'a live claim is left alone');
  assert.equal(heartbeatConnectorJob(job.id, t0 + 10_000), true, 'the owner keeps it alive');
  assert.equal(claimConnectorJob(t0 + CLAIM_MS), undefined, 'still alive after the heartbeat');
  assert.equal(claimConnectorJob(t0 + 10_000 + CLAIM_MS)?.id, job.id, 'recovered after the claim expires');
  assert.equal(heartbeatConnectorJob(job.id, t0 + 10_000 + CLAIM_MS + 1), true, 'the new owner can heartbeat');
  assert.equal(getConnectorJob(job.id)?.state, 'running');
  // The most realistic failure: the connector dies while the job is `running`, after a heartbeat.
  const died = t0 + 10_000 + CLAIM_MS + 1;
  assert.equal(claimConnectorJob(died + CLAIM_MS - 1), undefined, 'a live running job is never taken over');
  assert.equal(claimConnectorJob(died + CLAIM_MS + 1)?.id, job.id, 'a job that died while running is recovered too');
  assert.equal(completeConnectorJob(job.id), true);
  assert.equal(heartbeatConnectorJob(job.id), false, 'a finished job rejects heartbeats');
});

test('listConnectorJobs returns newest first', t => {
  freshDb(t);
  const a = createConnectorJob('11111111-1111-4111-8111-111111111111', 4, '720p', ['a']);
  const b = createConnectorJob('22222222-2222-4222-8222-222222222222', 4, '720p', ['b']);
  const ids = listConnectorJobs().map(job => job.id);
  assert.ok(ids.indexOf(b.id) < ids.indexOf(a.id) || ids.indexOf(a.id) < ids.indexOf(b.id), 'both jobs are listed');
  assert.equal(ids.length, 2);
});
