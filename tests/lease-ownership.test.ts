import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { GET, POST } from '../src/app/api/connector/jobs/route';
import { POST as DELIVER } from '../src/app/api/connector/deliver/route';
import {
  CLAIM_MS, attachSlotConstraint, beginConnectorDelivery, claimConnectorJob, claimConnectorJobById,
  completeConnectorJob, createConnectorJob, endConnectorDelivery, failConnectorJob, getConnectorJob,
  heartbeatConnectorJob, listClaimableConnectorJobs, listConnectorJobs, recordBilling, recordSlotUse,
  verifyConnectorLease,
  waitOrFailChargedConnectorJob,
} from '../src/lib/connector-jobs';
import { enqueueDirectJob } from '../src/lib/tiktok-direct-queue';
import { queueCharacterJob } from '../src/lib/character-jobs';

// Lease ownership (review keempat, Kritis 1) + wait invariant (Tinggi 1):
// a claim issues one random token; only its holder, before expiry, may
// mutate the job. A previous owner after reclaim is refused everywhere.

function freshDb(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-lease-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.ASKO_DB_PATH = join(dir, 'test.sqlite');
  process.env.ASKO_STORAGE_KEY = 'c'.repeat(64);
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_PRIVATE_PASSWORD: 'test-password-that-is-long-enough-1234', ASKO_STORAGE_KEY: 'ab'.repeat(32) });
  delete process.env.ASIKO_ACCOUNT_SLOTS;
  return { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64') };
}

const post = (body: unknown, headers: Record<string, string>) =>
  POST(new Request('http://localhost/api/connector/jobs', { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));

const DRAFT = '11111111-1111-4111-8111-111111111111';
// A readable legacy workspace (no slot decisions): without it the direct
// queue fails closed and nothing may claim (audit ketiga, Tinggi 1).
function seedLegacyWorkspace() {
  const profile = { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' };
  const data = { profile, profiles: [{ ...profile, id: 'main' }], activeProfileId: 'main', drafts: [] };
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    db.prepare('INSERT OR REPLACE INTO workspace VALUES (1,1,?)')
      .run(Buffer.concat([iv, cipher.getAuthTag(), body]));
  } finally { db.close(); }
}


test('race: A expires, B reclaims, every A mutation is refused and B keeps the job', async t => {
  const auth = freshDb(t);
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const t0 = Date.now();
  const a = claimConnectorJob(t0, 'machine-a');
  assert.ok(a?.leaseToken && a.leaseToken.length >= 16, 'claim issues a lease token');
  assert.equal(heartbeatConnectorJob(job.id, t0, { leaseToken: a.leaseToken }), true);

  // A goes silent past the lease while merely claimed on a second job, so B
  // can reclaim it (a running job would fail for review instead).
  const job2 = createConnectorJob('22222222-2222-4222-8222-222222222222', 8, '720p', ['sesi-a']);
  const a2 = claimConnectorJobById(job2.id, t0, 'machine-a');
  const b2 = claimConnectorJobById(job2.id, t0 + CLAIM_MS + 1, 'machine-b');
  assert.ok(b2?.leaseToken && b2.leaseToken !== a2?.leaseToken, 'reclaim rotates the token');

  const stale = { leaseToken: a2!.leaseToken };
  const now = t0 + CLAIM_MS + 2;
  assert.equal(verifyConnectorLease(job2.id, a2!.leaseToken, now), false, 'A no longer owns the lease');
  assert.equal(heartbeatConnectorJob(job2.id, now, stale), false, 'A heartbeat refused');
  assert.equal(getConnectorJob(job2.id)?.state, 'claimed', 'A heartbeat did not mark it running');
  assert.equal(waitOrFailChargedConnectorJob(job2.id, 'active_flow_slot_not_ready',
    undefined, undefined, now, { charged: 0, leaseToken: a2!.leaseToken }), false, 'A wait refused');
  assert.equal(failConnectorJob(job2.id, 'render_failed', now, stale), false, 'A fail refused');
  assert.equal(completeConnectorJob(job2.id, now, stale), false, 'A complete refused');
  assert.equal(recordBilling(job2.id, { charged: 24 }, stale, now), false, 'A billing refused');
  assert.equal(recordSlotUse(job2.id, { accountRef: 'a@example.com' }, stale, now), false,
    'A slot use refused');
  assert.equal(beginConnectorDelivery(job2.id, stale, now), 'lease_lost', 'A deliver refused');
  assert.equal(getConnectorJob(job2.id)?.creditsCharged, null, 'nothing A sent was recorded');

  // The same refusals through the connector route (real clock, live lease).
  const live = createConnectorJob('33333333-3333-4333-8333-333333333333', 8, '720p', ['sesi-a']);
  const owner = claimConnectorJobById(live.id, Date.now(), 'machine-b');
  for (const body of [
    { action: 'heartbeat', id: live.id, leaseToken: a2!.leaseToken },
    { action: 'heartbeat', id: live.id },
    { action: 'wait', id: live.id, code: 'active_flow_slot_not_ready', charged: 0 },
    { action: 'fail', id: live.id, code: 'render_failed' },
    { action: 'complete', id: live.id },
  ]) {
    assert.deepEqual(await (await post(body, auth)).json(), { ok: false },
      body.action + ' without the owner token is refused');
  }
  const brief = await post({ action: 'get_brief', id: live.id, leaseToken: a2!.leaseToken }, auth);
  assert.equal(brief.status, 409);
  assert.deepEqual(await brief.json(), { code: 'lease_lost' }, 'get_brief goes only to the owner');
  assert.equal(getConnectorJob(live.id)?.state, 'claimed', 'the job is untouched');
  assert.deepEqual(await (await post(
    { action: 'heartbeat', id: live.id, leaseToken: owner!.leaseToken }, auth)).json(), { ok: true },
    'the owner heartbeat still works');
});

test('the token is only on the claim return, never on reads', async t => {
  const auth = freshDb(t);
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJob();
  assert.ok(claimed?.leaseToken);
  assert.equal(getConnectorJob(job.id)?.leaseToken, undefined);
  assert.equal(listConnectorJobs()[0]?.leaseToken, undefined);
  const read = await (await GET(new Request(
    'http://localhost/api/connector/jobs?id=' + job.id, { headers: auth }))).json() as Record<string, unknown>;
  assert.ok(!('leaseToken' in read), 'GET never hands the token out');
});

test('a job claimed before lease tokens existed fails closed until reclaimed', async t => {
  const auth = freshDb(t);
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  claimConnectorJob();
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE connector_job SET lease_token=NULL, lease_owner=NULL WHERE id=?').run(job.id);
  db.close();
  assert.deepEqual(await (await post({ action: 'heartbeat', id: job.id }, auth)).json(), { ok: false });
  assert.deepEqual(await (await post(
    { action: 'heartbeat', id: job.id, leaseToken: 'anything-at-all-0123456789' }, auth)).json(),
    { ok: false }, 'no token matches a tokenless legacy claim');
  const reclaimed = claimConnectorJobById(job.id, Date.now() + CLAIM_MS + 1);
  assert.ok(reclaimed?.leaseToken, 'the next claim issues a token again');
});

test('wait invariant: scene charge and positive attestation are terminal, never parked', t => {
  freshDb(t);
  const scene = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const sceneClaim = claimConnectorJobById(scene.id);
  assert.equal(waitOrFailChargedConnectorJob(scene.id, 'active_flow_slot_not_ready',
    undefined, undefined, Date.now(),
    { charged: 0, billing: { charged: 0, scenes: [{ charged: 48 }] },
      leaseToken: sceneClaim!.leaseToken }), 'failed',
    'billing.scenes[].charged counts even when the total says 0');
  assert.deepEqual([getConnectorJob(scene.id)?.state, getConnectorJob(scene.id)?.error,
    getConnectorJob(scene.id)?.creditsCharged], ['failed', 'render_interrupted', 48]);

  const attested = createConnectorJob('22222222-2222-4222-8222-222222222222', 8, '720p', ['sesi-a']);
  const attestedClaim = claimConnectorJobById(attested.id);
  assert.equal(waitOrFailChargedConnectorJob(attested.id, 'active_flow_slot_insufficient',
    undefined, undefined, Date.now(),
    { charged: 48, leaseToken: attestedClaim!.leaseToken }), 'failed',
    'a positive attestation from claimed, without billing, does not park');
  assert.equal(getConnectorJob(attested.id)?.creditsCharged, 48, 'the attested charge is recorded');
});

test('wait sah from running: explicit charged:0 from the owner parks, billing synthesized', t => {
  freshDb(t);
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  assert.equal(heartbeatConnectorJob(job.id, Date.now(), { leaseToken: claimed!.leaseToken }), true);
  // flow_not_ready / usage-limit after the heartbeat: charged:0, no billing.
  assert.equal(waitOrFailChargedConnectorJob(job.id, 'active_flow_slot_not_ready',
    undefined, undefined, Date.now(),
    { charged: 0, leaseToken: claimed!.leaseToken }), 'waiting');
  const after = getConnectorJob(job.id);
  assert.equal(after?.state, 'waiting');
  assert.deepEqual(after?.billing, { charged: 0 }, 'the zero attestation is kept on the row');
  assert.equal(after?.leaseToken, undefined, 'a waiting job has no owner');

  // Without the attestation a running job still fails for review.
  const silent = createConnectorJob('22222222-2222-4222-8222-222222222222', 8, '720p', ['sesi-a']);
  const silentClaim = claimConnectorJobById(silent.id);
  heartbeatConnectorJob(silent.id, Date.now(), { leaseToken: silentClaim!.leaseToken });
  assert.equal(waitOrFailChargedConnectorJob(silent.id, 'active_flow_slot_not_ready',
    undefined, undefined, Date.now(), { leaseToken: silentClaim!.leaseToken }), 'failed');
});

test('recordBilling: terminal jobs are immutable and the charge is monotonic incl. scenes', t => {
  freshDb(t);
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  const guard = { leaseToken: claimed!.leaseToken };
  assert.equal(recordBilling(job.id, { charged: 0, scenes: [{ charged: 30 }] }, guard), true);
  assert.equal(getConnectorJob(job.id)?.creditsCharged, 30, 'scene sum is the charge');
  assert.equal(recordBilling(job.id, { charged: 0 }, guard), true);
  assert.equal(getConnectorJob(job.id)?.creditsCharged, 30, 'a later zero never lowers it');
  assert.equal(completeConnectorJob(job.id, Date.now(), guard), true);
  assert.equal(recordBilling(job.id, { charged: 99 }, guard), false, 'terminal billing is history');
  assert.equal(recordBilling(job.id, { charged: 99 }), false, 'also for internal callers');
  assert.equal(getConnectorJob(job.id)?.creditsCharged, 30);
});

test('recordBilling strips a final account the slot constraint refuses', t => {
  freshDb(t);
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  attachSlotConstraint(job.id, { slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main',
    allowFallback: false, fallbackSlots: [] }, { leaseToken: claimed!.leaseToken });
  assert.equal(recordBilling(job.id,
    { charged: 24, usedSlotId: 'zzz', usedAccountRef: 'evil@example.com', usedFallback: true },
    { leaseToken: claimed!.leaseToken }), true);
  const billing = getConnectorJob(job.id)?.billing as Record<string, unknown>;
  assert.equal(billing.charged, 24);
  assert.ok(!('usedSlotId' in billing) && !('usedAccountRef' in billing) && !('usedFallback' in billing),
    'refused used_* never reaches the stored billing');
});

test('deliver: only the owner, one at a time, repeat after success is idempotent', async t => {
  const auth = freshDb(t);
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  const guard = { leaseToken: claimed!.leaseToken };
  assert.equal(beginConnectorDelivery(job.id, guard), 'started');
  assert.equal(beginConnectorDelivery(job.id, guard), 'busy', 'a concurrent delivery is refused');
  assert.equal(beginConnectorDelivery(job.id, { leaseToken: 'stale-token-0123456789ab' }), 'lease_lost');
  assert.equal(endConnectorDelivery(job.id, guard), true);
  assert.equal(beginConnectorDelivery(job.id, guard), 'started', 'the owner may retry after a failure');
  assert.equal(endConnectorDelivery(job.id, guard), true);

  const form = () => {
    const data = new FormData();
    data.append('clip', new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' }), 'clip.mp4');
    data.append('duration', '8');
    return data;
  };
  const deliver = (lease?: string) => DELIVER(new Request('http://localhost/api/connector/deliver', {
    method: 'POST',
    headers: { ...auth, 'x-asko-job': job.id, ...(lease ? { 'x-asko-lease': lease } : {}) },
    body: form(),
  }));
  assert.equal((await deliver()).status, 409, 'no token, no delivery');
  assert.deepEqual(await (await deliver('stale-token-0123456789ab')).json(), { code: 'lease_lost' });
  assert.equal(getConnectorJob(job.id)?.state, 'claimed', 'refused deliveries change nothing');

  assert.equal(completeConnectorJob(job.id, Date.now(), guard), true);
  const repeat = await deliver(claimed!.leaseToken);
  assert.equal(repeat.status, 202, 'the owner repeating a lost-answer delivery succeeds');
  assert.equal(((await repeat.json()) as { alreadyDelivered?: boolean }).alreadyDelivered, true);
});

test('capability: flag on, a connector without slot capability claims no post or character', async t => {
  const auth = freshDb(t);
  process.env.ASIKO_ACCOUNT_SLOTS = 'internal';
  seedLegacyWorkspace();
  enqueueDirectJob('55555555-5555-4555-8555-555555555555', 'browser:toko', 'caption',
    Date.now() - 1000, 8, Buffer.from([1, 2, 3]), DRAFT);
  const legacyPost = await (await post({ action: 'claim_post', usernames: ['toko'] }, auth)).json() as
    { code?: string; id?: string };
  assert.deepEqual(legacyPost, { code: 'no_job', excludedAccounts: [] }, 'old connector is handed no post while the flag is on');
  const capablePost = await (await post({ action: 'claim_post', usernames: ['toko'], machine: 'VM-1',
    capabilities: { accountSlots: 1 } }, auth)).json() as { id?: string };
  assert.equal(capablePost.id, '55555555-5555-4555-8555-555555555555',
    'the same post is still there for a capable connector');

  queueCharacterJob('admin', { profile: 'main', name: 'Sari', gender: 'female', description: 'hijab hitam' });
  const legacyDraw = await (await post({ action: 'claim_character' }, auth)).json() as { code?: string };
  assert.deepEqual(legacyDraw, { code: 'no_job', excludedAccounts: [] }, 'old connector is handed no character job');
  const capableDraw = await (await post({ action: 'claim_character', machine: 'VM-1',
    capabilities: { accountSlots: 1 } }, auth)).json() as { prompt?: string };
  assert.ok(capableDraw.prompt, 'a capable connector still draws');
});

test('a damaged billing blob never breaks the charged guard', t => {
  freshDb(t);
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE connector_job SET billing='not json' WHERE id=?").run(job.id);
  db.close();
  assert.equal(listClaimableConnectorJobs().length, 1, 'damaged billing charges nothing, no throw');
  const db2 = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db2.prepare(`UPDATE connector_job SET billing='{"charged":0,"scenes":[1,"a",{"charged":48}]}'
    WHERE id=?`).run(job.id);
  db2.close();
  assert.equal(listClaimableConnectorJobs().length, 0, 'scene charge keeps it out of the queue');
  assert.equal(getConnectorJob(job.id)?.state, 'failed', 'and the sweep fails it for review');
});
