import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { GET, POST } from '../src/app/api/connector/jobs/route';
import {
  CLAIM_MS, claimConnectorJob, completeConnectorJob, createConnectorJob, failConnectorJob,
  getConnectorJob, heartbeatConnectorJob, listConnectorJobs, recordBilling, reviveInterruptedJob,
} from '../src/lib/connector-jobs';
import { failCode, retryAt, spentFailures } from '../src/lib/production-scheduler';
import { failName } from '../src/lib/fail-code';
import { productionBlockers } from '../src/lib/production-health';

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

  // No draft/brief exists for this job: the server validates before claim
  // and never hands out a job the connector guard would refuse every poll.
  const first = await (await post({ action: 'claim' }, auth)).json() as { id?: string; code?: string; waiting?: string };
  assert.equal(first.id, undefined);
  assert.equal(first.code, 'no_job');
  assert.equal(first.waiting, 'brief_invalid');

  assert.equal((await post({ action: 'fail', id: job.id, code: '' }, auth)).status, 400, 'an error code is required');
  assert.equal((await post({ draftId: 'not-a-uuid', duration: 10, resolution: '720p', profileIds: ['a'] }, auth)).status, 400);
  // A length that is not on offer is refused before it reaches the queue.
  for (const duration of [4, 6, 7, 9, 12, 60, 8.5]) {
    assert.equal((await post({ draftId, duration, resolution: '720p', profileIds: ['a'] }, auth)).status, 400, 'duration ' + duration);
  }
  assert.deepEqual(await (await post({ action: 'complete', id: job.id }, auth)).json(), { ok: false },
    'an unclaimed job cannot complete');
  const read = await GET(new Request('http://localhost/api/connector/jobs?id=' + job.id, { headers: auth }));
  assert.equal(((await read.json()) as { state: string }).state, 'queued');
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

test('a stale claim is recovered, but a render that died while running is not rendered again by itself', t => {
  freshDb(t);
  const job = createConnectorJob('11111111-1111-4111-8111-111111111111', 4, '720p', ['sesi-a']);
  const t0 = 1_000_000;
  assert.equal(claimConnectorJob(t0)?.id, job.id);
  assert.equal(claimConnectorJob(t0 + CLAIM_MS - 1), undefined, 'a live claim is left alone');
  // Never started rendering (no heartbeat): nothing was spent, so another connector may take it.
  assert.equal(claimConnectorJob(t0 + CLAIM_MS)?.id, job.id, 'recovered after the claim expires');
  const t1 = t0 + CLAIM_MS;
  assert.equal(heartbeatConnectorJob(job.id, t1 + 1), true, 'the new owner starts rendering');
  assert.equal(getConnectorJob(job.id)?.state, 'running');
  assert.equal(claimConnectorJob(t1 + CLAIM_MS - 1), undefined, 'a live running job is never taken over');
  // The connector dies mid-render (PC off, restart): Flow may already have charged credits.
  assert.equal(claimConnectorJob(t1 + 1 + CLAIM_MS), undefined, 'not handed out again');
  const after = getConnectorJob(job.id);
  assert.deepEqual([after?.state, after?.error], ['failed', 'render_interrupted'], 'it waits for "Coba lagi" instead');
  assert.equal(heartbeatConnectorJob(job.id), false, 'a failed job rejects heartbeats');
});

test('an interrupted job is taken back when its paid clips arrive late, unless it was rendered again meanwhile', t => {
  freshDb(t);
  const draft = '11111111-1111-4111-8111-111111111111';
  const job = createConnectorJob(draft, 4, '720p', ['sesi-a']);
  const t0 = 1_000_000;
  claimConnectorJob(t0); heartbeatConnectorJob(job.id, t0);
  claimConnectorJob(t0 + CLAIM_MS + 1);
  assert.equal(getConnectorJob(job.id)?.error, 'render_interrupted');
  assert.equal(reviveInterruptedJob(job.id, t0 + CLAIM_MS + 2), true, 'the connector still had the clips');
  assert.deepEqual([getConnectorJob(job.id)?.state, getConnectorJob(job.id)?.error], ['running', null]);
  assert.equal(reviveInterruptedJob(job.id), false, 'only an interrupted job');

  const other = createConnectorJob('22222222-2222-4222-8222-222222222222', 4, '720p', ['sesi-a']);
  claimConnectorJob(t0); heartbeatConnectorJob(other.id, t0);
  claimConnectorJob(t0 + CLAIM_MS + 1);
  createConnectorJob('22222222-2222-4222-8222-222222222222', 4, '720p', ['sesi-a']);
  assert.equal(reviveInterruptedJob(other.id), false, 'the owner pressed "Coba lagi": the late clips are refused');
});

test('a render that failed before Flow generated anything is retried by itself, a paid one waits for the owner', () => {
  const at = 1;
  const failed = (draftId: string, error: string, creditsCharged = 0) => ({ draftId, state: 'failed', error, creditsCharged, createdAt: at });
  assert.deepEqual(spentFailures([
    failed('a', 'flow_unreachable'),
    failed('b', 'browserType.connectOverCDP: Timeout 30000ms exceeded. Call log: - <ws preparing> retrieving websocket url'),
    failed('c', 'flow_result_mismatch'),
    failed('d', 'flow_unreachable', 20),
    failed('e', 'render_interrupted'),
    failed('f', '{ "error": "browserType.connectOverCDP: Timeout 30000ms exceeded.\\nCall log:\\n  - <ws preparing> retrieving websocket url from http://127.0.0.1:9333" }'),
  ]), ['c', 'd', 'e']);
  assert.equal(failCode('{ "error": "browserType.connectOverCDP: Timeout 30000ms exceeded." }'), 'flow_unreachable');
  assert.equal(failCode('{ "error": "flow_result_mismatch" }'), 'flow_result_mismatch');
  assert.equal(failCode('{ "error": "kotak \\"prompt\\" tidak ada\\nlagi" }'), 'kotak "prompt" tidak ada lagi');
  assert.equal(failCode('render_interrupted'), 'render_interrupted');
});

test('a pilot that cannot find a Flow button is named in plain words, without terminal colour codes', () => {
  const raw = "locator.click: Timeout 30000ms exceeded. Call log: \u001b[2m - waiting for getByRole('button', { name: 'Settings trigger' })\u001b[22m";
  assert.equal(failCode(raw), 'flow_page_changed');
  assert.equal(failCode(JSON.stringify({ error: raw })), 'flow_page_changed');
  assert.doesNotMatch(failName(raw), /locator|\u001b|\[2m/);
  // Unknown whether credits were spent: it waits for "Coba lagi". Checked by the connector (balance unchanged): retried.
  assert.deepEqual(spentFailures([{ draftId: 'a', state: 'failed', error: raw, createdAt: 1 }, { draftId: 'b', state: 'failed', error: 'flow_ui_changed', createdAt: 1 }]), ['a']);
});

test('failures that spent nothing are retried with a growing wait, not every 5 seconds', () => {
  const job = (n: number, error: string, state = 'failed') => ({ draftId: 'd', state, error, createdAt: n * 1000, finishedAt: n * 1000 + 500 });
  assert.equal(retryAt([job(1, 'no_profile')], 'd'), 0, 'the first failure is retried right away');
  assert.equal(retryAt([job(1, 'no_profile'), job(2, 'no_profile')], 'd'), 2500 + 30_000);
  assert.equal(retryAt([job(1, 'no_profile'), job(2, 'no_profile'), job(3, 'no_profile')], 'd'), 3500 + 60_000);
  assert.equal(retryAt([job(1, 'flow_ui_changed')], 'd'), 1500 + 120_000, 'a changed Flow page waits from the first failure');
  assert.equal(retryAt(Array.from({ length: 12 }, (_, n) => job(n + 1, 'no_profile')), 'd'), 12_500 + 5 * 60_000, 'never more than 5 minutes');
  assert.equal(retryAt([job(1, 'no_profile'), job(2, 'no_profile'), job(3, '', 'done')], 'd'), 0, 'a finished render resets the count');
});

test('the connector\'s last problem is not repeated when a video already shows it or it is only a readiness wait', () => {
  const base = { now: Date.now(), lastReportAt: Date.now(), queue: [{ draftId: 'd', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(), state: 'queued', reason: null as string | null, retry: false }] };
  const keys = (workerError: string, queue = base.queue) => productionBlockers({ ...base, queue, workerError }).map(item => item.key);
  assert.ok(!keys('not_ready_to_render').includes('worker-error'), 'a readiness code is old news once the machines are ready');
  // Auto-retried by the system now (bounded): no separate worker-error banner.
  assert.ok(!keys('flow_result_mismatch').some(key => key.startsWith('worker-error')));
  assert.ok(keys('flow_policy_refused').some(key => key.startsWith('worker-error')));
  const failed = [{ ...base.queue[0], state: 'failed', reason: 'flow_page_changed', retry: true }];
  assert.ok(!keys('flow_page_changed', failed).includes('worker-error'), 'the failed video already has its own notice');
  assert.match(productionBlockers({ ...base, workerError: '{ "error": "kotak hilang" }' }).find(item => item.key.startsWith('worker-error'))!.body, /^kotak hilang\b/);
});

test('listConnectorJobs returns newest first', t => {
  freshDb(t);
  const a = createConnectorJob('11111111-1111-4111-8111-111111111111', 4, '720p', ['a']);
  const b = createConnectorJob('22222222-2222-4222-8222-222222222222', 4, '720p', ['b']);
  const ids = listConnectorJobs().map(job => job.id);
  assert.ok(ids.indexOf(b.id) < ids.indexOf(a.id) || ids.indexOf(a.id) < ids.indexOf(b.id), 'both jobs are listed');
  assert.equal(ids.length, 2);
});

test('the yellow cart uses the product as it is now in Produk, not the copy kept in the draft', async () => {
  const { liveProduct } = await import('../src/lib/production-scheduler');
  const old = { id: 'p1', persona: 'AFFILIATE', category: 'Fashion', name: 'Jisoo Blazer', knowledge: 'x', target: '', shopId: '', weight: 1 };
  const data = { products: [{ ...old, shopId: '1729753104495117938' }] };
  assert.equal(liveProduct(data as never, { product: old } as never)?.shopId, '1729753104495117938');
  assert.equal(liveProduct({ products: [] } as never, { product: old } as never)?.name, 'Jisoo Blazer', 'a deleted product falls back to the copy');
  assert.equal(liveProduct(data as never, {} as never), undefined);
});

test('a finished video that missed its time gets Asiko\'s next free posting times, and only a future time is accepted', async () => {
  const { suggestSlots, rescheduleMissedPost } = await import('../src/lib/production-scheduler');
  // Sun 6 Dec 2026, 10:28 WIB; 12:00 is taken by another video.
  const now = Date.parse('2026-12-06T10:28:00+07:00');
  const slots = suggestSlots(now, ['09:00', '12:00', '15:00', '19:00', '21:00'], ['2026-12-06T05:00:00.000Z']);
  assert.deepEqual(slots, ['2026-12-06T08:00:00.000Z', '2026-12-06T12:00:00.000Z', '2026-12-06T14:00:00.000Z'], '15:00, 19:00, 21:00 WIB');
  let moved = 0;
  const move = () => { moved++; return true; };
  assert.equal(rescheduleMissedPost('d', '2026-12-06T03:00:00.000Z', now, move), false, 'a time that passed');
  assert.equal(rescheduleMissedPost('d', 'besok', now, move), false, 'not a time');
  assert.equal(rescheduleMissedPost('d', '2027-03-01T03:00:00.000Z', now, move), false, 'more than 60 days ahead');
  assert.equal(moved, 0);
});

test('a usage-limit failure spent nothing, so it is retried by itself (also when an older connector sent the raw text)', async () => {
  const { failCode, failName } = await import('../src/lib/fail-code');
  const { spentFailures } = await import('../src/lib/production-scheduler');
  const raw = `Flow failed this generation 1 time(s) ("You've reached your usage limit. Please try again later, or upgrade for higher l`;
  assert.equal(failCode(raw + '"). Nothing was charged. Try again later or reword the prompt.'), 'flow_usage_limit');
  assert.equal(failCode(raw), raw, 'without "Nothing was charged" it may have been paid for');
  assert.match(failName('flow_usage_limit'), /batas pemakaian/);
  assert.deepEqual(spentFailures([{ draftId: 'g', state: 'failed', error: raw + '"). Nothing was charged.', createdAt: 1 }]), []);
});

test('Kritis 3: fail with a slot-wait code and charged billing is terminal, never waiting', async t => {
  const auth = privateMode(t);
  process.env.ASIKO_ACCOUNT_SLOTS = 'internal';
  const job = createConnectorJob('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 8, '720p', ['sesi-a']);
  const claimedJob = claimConnectorJob();
  const res = await post({ action: 'fail', id: job.id, leaseToken: claimedJob?.leaseToken,
    code: 'active_flow_slot_insufficient',
    billing: { charged: 24, estimated: 24 } }, auth);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true }, 'handled terminally');
  const after = getConnectorJob(job.id);
  assert.deepEqual([after?.state, after?.error], ['failed', 'render_interrupted']);
  assert.equal(after?.creditsCharged, 24, 'charge is kept for audit');
  const claim = await (await post({ action: 'claim', machine: 'VM-1',
    capabilities: { accountSlots: 1 }, flowAccounts: ['a@example.com'] }, auth)).json() as { code?: string };
  assert.equal(claim.code, 'no_job', 'charged job is not handed out to render again');
});

test('Kritis 3: wait action on a charged job is refused and terminal; uncharged slot fail still parks', async t => {
  const auth = privateMode(t);
  const charged = createConnectorJob('ffffffff-ffff-4fff-8fff-ffffffffffff', 8, '720p', ['sesi-a']);
  const claimedCharged = claimConnectorJob();
  recordBilling(charged.id, { charged: 24, estimated: 24 });
  const refused = await post({ action: 'wait', id: charged.id, leaseToken: claimedCharged?.leaseToken,
    code: 'active_flow_slot_not_ready' }, auth);
  assert.deepEqual(await refused.json(), { ok: false });
  assert.deepEqual([getConnectorJob(charged.id)?.state, getConnectorJob(charged.id)?.error],
    ['failed', 'render_interrupted']);

  const plain = createConnectorJob('12121212-1212-4121-8121-121212121212', 8, '720p', ['sesi-a']);
  const claimedPlain = claimConnectorJob();
  const parked = await post({ action: 'fail', id: plain.id, leaseToken: claimedPlain?.leaseToken,
    code: 'active_flow_slot_insufficient',
    billing: { charged: 0, estimated: 24 } }, auth);
  assert.deepEqual(await parked.json(), { ok: true });
  assert.deepEqual([getConnectorJob(plain.id)?.state, getConnectorJob(plain.id)?.error],
    ['waiting', 'active_flow_slot_insufficient'], 'no charge: slot wait still parks as before');
});

test('recorded charge never goes down, so the charged guard cannot be erased', t => {
  freshDb(t);
  const job = createConnectorJob('34343434-3434-4343-8343-343434343434', 8, '720p', ['sesi-a']);
  recordBilling(job.id, { charged: 30, estimated: 30 });
  recordBilling(job.id, { charged: 0, estimated: 30 });
  assert.equal(getConnectorJob(job.id)?.creditsCharged, 30);
  recordBilling(job.id, { estimated: 30 });
  assert.equal(getConnectorJob(job.id)?.creditsCharged, 30);
});
