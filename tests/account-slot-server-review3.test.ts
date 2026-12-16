import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { POST } from '../src/app/api/connector/jobs/route';
import {
  activeSlotHealthyElsewhere, queueWaitReasonLabel, slotAffinity, validSlotConstraint,
} from '../src/lib/account-slot-queue';
import { ensureQueueReconcileTimer, reconcileOnRead } from '../src/lib/account-slot-reconcile';
import {
  CLAIM_MS, attachSlotConstraint, claimConnectorJobById, createConnectorJob, getConnectorJob,
  heartbeatConnectorJob, readConnectorMachineStatuses, readConnectorStatus, recordBilling,
  recordConnectorStatus, recordSlotUse, sanitizeConnectorBilling, sanitizeConnectorReport,
  waitConnectorJob, waitOrFailChargedConnectorJob,
} from '../src/lib/connector-jobs';
import { validBriefForClaim } from '../src/lib/connector-deliver';
import { normalizeConnectorResources } from '../src/lib/connector-resources';

function freshDb(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-review3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.ASKO_DB_PATH = join(dir, 'test.sqlite');
  delete process.env.ASIKO_ACCOUNT_SLOTS;
}
function privateMode(t: { after: (fn: () => void) => void }) {
  freshDb(t);
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_PRIVATE_PASSWORD: 'test-password-review3-0123456789abcdef',
    ASKO_STORAGE_KEY: '00'.repeat(32),
  });
  return { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64') };
}
const post = (body: unknown, headers: Record<string, string>) =>
  POST(new Request('http://localhost/api/connector/jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }));

const constraint = {
  slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main',
  machine: 'VM-1', profileRef: 'sesi-a', allowFallback: true,
  fallbackSlots: [{ slotId: 'b', accountRef: 'b@example.com', machine: 'VM-1', profileRef: 'sesi-b' }],
};
let draftSeq = 0;
const mkJob = () => createConnectorJob(
  `12345678-1234-4123-8123-${String(++draftSeq).padStart(12, '0')}`, 8, '720p', ['sesi-a']);

test('wait invariant: running parks only with charged:0 attestation + forwarded billing', t => {
  freshDb(t);
  // Claimed (not started): parks as before, no attestation needed.
  const claimed = mkJob();
  claimConnectorJobById(claimed.id);
  assert.equal(waitConnectorJob(claimed.id, 'active_flow_slot_insufficient', constraint), true);
  assert.equal(getConnectorJob(claimed.id)?.state, 'waiting');

  // Running without attestation: terminal/review, never waiting.
  const running = mkJob();
  claimConnectorJobById(running.id);
  heartbeatConnectorJob(running.id);
  assert.equal(waitOrFailChargedConnectorJob(running.id, 'active_flow_slot_not_ready'), 'failed');
  assert.deepEqual([getConnectorJob(running.id)?.state, getConnectorJob(running.id)?.error],
    ['failed', 'render_interrupted']);

  // Running with an explicit charged:0 attestation but no billing
  // forwarded (flow_not_ready / usage-limit after heartbeat): parks, the
  // server synthesizes the {charged:0} billing. Without the attestation
  // (above) it is still terminal.
  const half = mkJob();
  claimConnectorJobById(half.id);
  heartbeatConnectorJob(half.id);
  assert.equal(waitOrFailChargedConnectorJob(half.id, 'active_flow_slot_not_ready',
    undefined, undefined, Date.now(), { charged: 0 }), 'waiting');
  assert.equal(getConnectorJob(half.id)?.state, 'waiting');

  // Running with attestation + forwarded billing charged:0: parks, billing kept.
  const attested = mkJob();
  claimConnectorJobById(attested.id);
  attachSlotConstraint(attested.id, constraint);
  heartbeatConnectorJob(attested.id);
  assert.equal(waitOrFailChargedConnectorJob(attested.id, 'active_flow_slot_insufficient',
    undefined, undefined, Date.now(),
    { charged: 0, billing: { charged: 0, estimated: 24, cookie: 'secret' } }), 'waiting');
  const parked = getConnectorJob(attested.id);
  assert.equal(parked?.state, 'waiting');
  assert.deepEqual(parked?.billing, { charged: 0, estimated: 24 });

  // Running forwarding a real charge: recorded and terminal, never re-rendered.
  const charged = mkJob();
  claimConnectorJobById(charged.id);
  heartbeatConnectorJob(charged.id);
  assert.equal(waitOrFailChargedConnectorJob(charged.id, 'active_flow_slot_not_ready',
    undefined, undefined, Date.now(),
    { charged: 0, billing: { charged: 24, estimated: 24 } }), 'failed',
    'a forwarded charge beats a charged:0 claim');
  assert.equal(getConnectorJob(charged.id)?.creditsCharged, 24);
  assert.equal(getConnectorJob(charged.id)?.state, 'failed');
});

test('wait/fail routes carry the attestation and record the final account', async t => {
  const auth = privateMode(t);
  const running = mkJob();
  const runningClaim = claimConnectorJobById(running.id);
  attachSlotConstraint(running.id, constraint);
  heartbeatConnectorJob(running.id);
  const refused = await post({ action: 'wait', id: running.id, leaseToken: runningClaim?.leaseToken,
    code: 'active_flow_slot_not_ready' }, auth);
  assert.deepEqual(await refused.json(), { ok: false });
  assert.equal(getConnectorJob(running.id)?.state, 'failed',
    'owner wait without a charged:0 attestation is terminal, not parked');

  const attested = mkJob();
  const attestedClaim = claimConnectorJobById(attested.id);
  attachSlotConstraint(attested.id, constraint);
  heartbeatConnectorJob(attested.id);
  const parked = await post({ action: 'wait', id: attested.id, leaseToken: attestedClaim?.leaseToken,
    code: 'active_flow_slot_insufficient',
    charged: 0, billing: { charged: 0, estimated: 24, sessionToken: 'secret' } }, auth);
  assert.deepEqual(await parked.json(), { ok: true });
  assert.equal(getConnectorJob(attested.id)?.state, 'waiting');
  assert.deepEqual(getConnectorJob(attested.id)?.billing, { charged: 0, estimated: 24 });

  // Fail records the validated final (fallback) account before going terminal.
  const failed = mkJob();
  const failedClaim = claimConnectorJobById(failed.id);
  attachSlotConstraint(failed.id, constraint);
  heartbeatConnectorJob(failed.id, Date.now());
  recordSlotUse(failed.id, { slotId: 'a', accountRef: 'a@example.com' });
  const res = await post({ action: 'fail', id: failed.id, leaseToken: failedClaim?.leaseToken,
    code: 'flow_not_ready',
    billing: { charged: 24, estimated: 24, usedSlotId: 'b', usedAccountRef: 'b@example.com',
      usedFallback: false, cookie: 'secret' } }, auth);
  assert.deepEqual(await res.json(), { ok: true });
  const after = getConnectorJob(failed.id);
  assert.equal(after?.state, 'failed');
  assert.deepEqual([after?.usedSlotId, after?.usedAccountRef, after?.usedFallback],
    ['b', 'b@example.com', true], 'final fallback account wins over the heartbeat account');
  // Billing's usedFallback is derived from the constraint match (b is a
  // fallback), never the caller's claimed false.
  assert.deepEqual(after?.billing,
    { charged: 24, estimated: 24, usedSlotId: 'b', usedAccountRef: 'b@example.com', usedFallback: true });
});

test('billing/report allowlists drop cookie/session/token and foreign fields, stored and read back', t => {
  freshDb(t);
  assert.deepEqual(sanitizeConnectorBilling({
    charged: 24, estimated: 24, cookie: 'x', session: 'y', token: 'z', nested: { cookie: 'x' },
    account: 'A@Example.com', projectUrl: 'https://evil.example/phish',
    scenes: [{ charged: 24, cookie: 'x' }],
  }), { charged: 24, estimated: 24, account: 'a@example.com', scenes: [{ charged: 24 }] });
  assert.equal(sanitizeConnectorBilling('cookie=secret'), undefined);

  const job = mkJob();
  recordBilling(job.id, { charged: 24, estimated: 24, cookie: 'secret', authorization: 'Bearer x' });
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const stored = db.prepare('SELECT billing FROM connector_job WHERE id=?').get(job.id) as { billing: string };
  assert.equal(stored.billing.includes('secret'), false);
  // A legacy poisoned row is cleaned on read, never handed back verbatim.
  db.prepare('UPDATE connector_job SET billing=? WHERE id=?')
    .run(JSON.stringify({ charged: 24, cookie: 'secret', sessionId: 'abc' }), job.id);
  db.close();
  assert.deepEqual(getConnectorJob(job.id)?.billing, { charged: 24 });

  const clean = recordConnectorStatus({
    machine: 'VM-1', cookie: 'secret', sessionToken: 'abc',
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com', credits: 42,
      cookie: 'secret', accounts: [{ account: 'a@example.com', credits: 42, token: 'x' }] }],
    tiktok: [{ profileId: 'sesi-a', username: 'toko', session: 'x' }],
    worker: { renderer: true, busy: false, lastError: null, handled: 3, cookie: 'x' },
  });
  assert.equal(JSON.stringify(clean).includes('secret'), false);
  const machines = readConnectorMachineStatuses();
  assert.equal(JSON.stringify(machines).includes('secret'), false);
  assert.equal(machines[0].profiles.length, 1);
  const merged = readConnectorStatus();
  assert.equal(JSON.stringify(merged).includes('secret'), false);

  // Poisoned stored report is sanitized on read too.
  const db2 = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db2.prepare('UPDATE connector_machine_status SET payload=? WHERE machine=?')
    .run(JSON.stringify({ machine: 'VM-1', cookie: 'secret', profiles: [] }), 'VM-1');
  db2.close();
  assert.equal(JSON.stringify(readConnectorMachineStatuses()).includes('secret'), false);
  assert.deepEqual(sanitizeConnectorReport(null), { profiles: [], tiktok: [] });
});

test('recordSlotUse validates against constraint/fallback and never overwrites terminal', t => {
  freshDb(t);
  const job = mkJob();
  claimConnectorJobById(job.id);
  attachSlotConstraint(job.id, constraint);
  assert.equal(recordSlotUse(job.id, { slotId: 'zzz', accountRef: 'evil@example.com' }), false);
  assert.equal(getConnectorJob(job.id)?.usedSlotId, null);
  assert.equal(recordSlotUse(job.id, { accountRef: 'B@Example.com', usedFallback: false }), true);
  assert.deepEqual([getConnectorJob(job.id)?.usedSlotId, getConnectorJob(job.id)?.usedFallback],
    ['b', true], 'fallback derived from the match, not the caller flag');
  assert.equal(recordSlotUse(job.id, { slotId: 'a', accountRef: 'b@example.com' }), false,
    'slot/account pair must match one constraint entry');
  // Fallback not allowed: refused.
  const noFallback = mkJob();
  claimConnectorJobById(noFallback.id);
  attachSlotConstraint(noFallback.id, { ...constraint, allowFallback: false, fallbackSlots: [] });
  assert.equal(recordSlotUse(noFallback.id, { slotId: 'b', accountRef: 'b@example.com' }), false);
  assert.equal(recordSlotUse(noFallback.id, { slotId: 'a', accountRef: 'a@example.com' }), true);
  // Terminal jobs keep their final record.
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE connector_job SET state='done' WHERE id=?").run(noFallback.id);
  db.close();
  assert.equal(recordSlotUse(noFallback.id, { slotId: 'b', accountRef: 'b@example.com' }), false);
  assert.equal(getConnectorJob(noFallback.id)?.usedSlotId, 'a');
});

test('affinity: profileRef mandatory, only ready accounts claim, reasons named', () => {
  const claim = (flowProfiles: unknown, flowAccounts: string[] = []) =>
    slotAffinity(constraint, { machine: 'VM-1', flowAccounts, flowProfiles: flowProfiles as never },
      { creditsNeeded: 24 });
  assert.deepEqual(claim([{ accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 42 }]),
    { ok: true, via: 'active' });
  assert.deepEqual(claim([], ['a@example.com']),
    { ok: false, reason: 'profile_not_detected' }, 'pairs present but empty: bare listing does not serve');
  for (const pair of [
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 42, resting: true },
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 42, gate: 'AGE_RESTRICTED' },
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 42, problem: 'flow_not_ready' },
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 10 },
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 42, status: 'NEEDS_LOGIN' },
  ]) {
    assert.deepEqual(claim([pair]), { ok: false, reason: 'account_not_ready' }, JSON.stringify(pair));
  }
  // Unread balance still claims: it is read live before spend.
  assert.deepEqual(claim([{ accountRef: 'a@example.com', profileRef: 'sesi-a', credits: null }]),
    { ok: true, via: 'active' });
  // Ready fallback serves when the active window is not ready here.
  assert.deepEqual(claim([
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 0 },
    { accountRef: 'b@example.com', profileRef: 'sesi-b', credits: 42 },
  ]), { ok: true, via: 'fallback' });
  assert.match(queueWaitReasonLabel('active_flow_slot_not_ready') ?? '', /belum siap/);
});

test('fallback-only machine does not jump ahead of a healthy active account elsewhere', () => {
  const reports = [{
    machine: 'VM-1', fresh: true,
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com', credits: 42,
      accounts: [{ account: 'a@example.com', credits: 42 }] }],
  }];
  assert.equal(activeSlotHealthyElsewhere(constraint, reports, 'VM-2', { creditsNeeded: 24 }), true);
  assert.equal(activeSlotHealthyElsewhere(constraint, reports, 'VM-1', { creditsNeeded: 24 }), false,
    'own machine never defers itself');
  assert.equal(activeSlotHealthyElsewhere(constraint,
    [{ ...reports[0], fresh: false }], 'VM-2', { creditsNeeded: 24 }), false, 'stale report does not block fallback');
  assert.equal(activeSlotHealthyElsewhere(constraint,
    [{ machine: 'VM-1', fresh: true, profiles: [{ id: 'sesi-a', status: 'READY',
      accounts: [{ account: 'a@example.com', credits: 5 }] }] }], 'VM-2', { creditsNeeded: 24 }), false,
    'under-funded active does not block fallback');
  assert.equal(activeSlotHealthyElsewhere(constraint,
    [{ ...reports[0], worker: { renderer: true, busy: true } }], 'VM-2', { creditsNeeded: 24 }), false,
    'busy active machine does not defer fallback');
  assert.equal(activeSlotHealthyElsewhere(constraint,
    [{ ...reports[0], resources: { held: true } }], 'VM-2', { creditsNeeded: 24 }), false,
    'resource-held active machine does not defer fallback');
  assert.equal(activeSlotHealthyElsewhere({ ...constraint, machine: 'VM-9' }, reports, 'VM-2'), false,
    'bound to another machine: this report is not the bound window');
});

test('brief/constraint shape validation before claim', () => {
  assert.equal(validBriefForClaim(undefined), false);
  assert.equal(validBriefForClaim({ title: 'X' }), false);
  assert.equal(validBriefForClaim({
    title: 'Produk', goal: 'Jual', persona: 'SELLER', cta: 'Beli', voice: 'female',
  }), true);
  assert.equal(validSlotConstraint(constraint), true);
  assert.equal(validSlotConstraint({ ...constraint, accountRef: 'bukan-email' }), false);
  assert.equal(validSlotConstraint({ ...constraint, allowFallback: false }), false,
    'fallback list without consent is malformed');
  assert.equal(validSlotConstraint({ ...constraint,
    fallbackSlots: [{ slotId: 'a', accountRef: 'b@example.com' }] }), false, 'duplicate slot id');
});

test('reconcile on read sweeps expired running without a connector poll; timer arms once', t => {
  freshDb(t);
  const job = mkJob();
  const t0 = Date.now() - CLAIM_MS - 1000;
  claimConnectorJobById(job.id, t0);
  heartbeatConnectorJob(job.id, t0);
  assert.equal(getConnectorJob(job.id)?.state, 'running');
  const result = reconcileOnRead(Date.now(), 0);
  assert.ok(result);
  assert.deepEqual([getConnectorJob(job.id)?.state, getConnectorJob(job.id)?.error],
    ['failed', 'render_interrupted']);
  assert.equal(ensureQueueReconcileTimer(60_000), false, 'already armed by the read');
});

test('resource snapshot: stale flagged, percents clamped', () => {
  const now = Date.parse('2026-12-16T05:00:00.000Z');
  const stale = normalizeConnectorResources({
    held: false, reasons: [], ram: { totalBytes: 4, availableBytes: 2, usedPercent: 140 },
    swap: {}, disk: {}, openWindows: 2, activeWindows: 1, maxActiveWindows: 1,
    checkedAt: '2026-12-16T04:00:00.000Z',
  }, now);
  assert.equal(stale?.stale, true);
  assert.equal(stale?.ram.usedPercent, 100);
  const fresh = normalizeConnectorResources({
    held: false, reasons: [], ram: {}, swap: {}, disk: {},
    openWindows: 0, activeWindows: 0, maxActiveWindows: 1,
    checkedAt: '2026-12-16T04:59:00.000Z',
  }, now);
  assert.equal(fresh?.stale, false);
});
