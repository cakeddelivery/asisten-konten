import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  accountSlotMode, accountSlotsEnabled, flowSlotConstraint, queueFlowSlotConstraint,
  queuePlanId, slotAffinity,
} from '../src/lib/account-slot-queue';
import { DRAFT_MISSING_TERMINAL_MS, reconcileWaitingSlotJobs } from '../src/lib/account-slot-reconcile';
import {
  CLAIM_MS, attachSlotConstraint, claimConnectorJob, claimConnectorJobById, createConnectorJob,
  ensureConnectorJob, getConnectorJob, heartbeatConnectorJob, listClaimableConnectorJobs, listWaitingSlotJobs,
  recordBilling, recordSlotUse, releaseConnectorJob, reparkWaitingSlotJob, resumeWaitingSlotJob,
  resumeWaitingSlotJobs, slotWaitRetryMs, sweepExpiredConnectorJobs, waitConnectorJob,
} from '../src/lib/connector-jobs';

function freshDb(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-slot-queue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.ASKO_DB_PATH = join(dir, 'test.sqlite');
}

const slot = (id: string, accountRef: string, active: boolean, allowFallback = false) => ({
  id, platform: 'flow' as const, label: accountRef, businessProfileId: 'main',
  accountRef, active, allowFallback,
  createdAt: '2026-12-16T00:00:00.000Z', updatedAt: '2026-12-16T00:00:00.000Z',
});

test('flag defaults off; internal/on enable only the shared production queue', () => {
  assert.equal(accountSlotMode({}), 'off');
  assert.equal(accountSlotMode({ ASIKO_ACCOUNT_SLOTS: 'bogus' }), 'off');
  assert.equal(accountSlotsEnabled({}), false);
  assert.equal(accountSlotsEnabled({ ASIKO_ACCOUNT_SLOTS: 'internal' }), true);
  assert.equal(accountSlotsEnabled({ ASIKO_ACCOUNT_SLOTS: 'on' }), true);
  assert.equal(accountSlotsEnabled({ ASIKO_ACCOUNT_SLOTS: 'on' }, false), false);
});

test('constraint carries active slot only unless fallback was explicitly enabled', () => {
  const data = { accountSlots: [slot('a', 'A@Example.com', true), slot('b', 'b@example.com', false)] };
  const only = flowSlotConstraint(data, 'main');
  assert.equal(only.ok, true);
  if (only.ok) {
    assert.equal(only.constraint.accountRef, 'a@example.com');
    assert.deepEqual(only.constraint.fallbackSlots, []);
  }
  const withFallback = flowSlotConstraint(
    { accountSlots: [slot('a', 'a@example.com', true, true), slot('b', 'b@example.com', false)] }, 'main');
  assert.equal(withFallback.ok, true);
  if (withFallback.ok) assert.deepEqual(withFallback.constraint.fallbackSlots,
    [{ slotId: 'b', accountRef: 'b@example.com' }]);
  assert.deepEqual(flowSlotConstraint({ accountSlots: [] }, 'main'),
    { ok: false, code: 'no_active_flow_slot', businessProfileId: 'main' });
});

test('insufficient active slot parks the same job; activating another slot resumes it without a duplicate', t => {
  freshDb(t);
  const draft = '11111111-1111-4111-8111-111111111111';
  const job = createConnectorJob(draft, 8, '720p', ['sesi-a']);
  assert.equal(claimConnectorJob()?.id, job.id);
  const first = { slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main', allowFallback: false, fallbackSlots: [] };
  assert.equal(attachSlotConstraint(job.id, first), true);
  assert.equal(getConnectorJob(job.id)?.slotAccountRef, 'a@example.com');
  assert.equal(waitConnectorJob(job.id, 'active_flow_slot_insufficient', first), true);
  assert.equal(getConnectorJob(job.id)?.state, 'waiting');
  assert.equal(getConnectorJob(job.id)?.error, 'active_flow_slot_insufficient');
  assert.equal(claimConnectorJob(), undefined, 'a waiting job is not handed out');
  assert.equal(ensureConnectorJob(draft, 8, '720p', ['sesi-a'])?.id, job.id,
    'the scheduler does not create a second job for the same draft');

  const next = { slotId: 'b', accountRef: 'b@example.com', businessProfileId: 'main', allowFallback: false, fallbackSlots: [] };
  assert.equal(resumeWaitingSlotJobs(next), 1);
  const resumed = getConnectorJob(job.id);
  assert.equal(resumed?.state, 'queued');
  assert.equal(resumed?.error, null);
  assert.equal(resumed?.slotId, 'b');
  assert.equal(claimConnectorJob()?.id, job.id, 'the same job continues');
});

test('fallback use is recorded on the job; legacy jobs carry no slot', t => {
  freshDb(t);
  const legacy = createConnectorJob('22222222-2222-4222-8222-222222222222', 8, '720p', ['sesi-a']);
  assert.equal(getConnectorJob(legacy.id)?.slotId, null);
  assert.equal(claimConnectorJob()?.id, legacy.id, 'legacy job still claims with flag off behaviour');
  assert.equal(recordSlotUse(legacy.id, { slotId: 'b', accountRef: 'B@Example.com', usedFallback: true }), true);
  const used = getConnectorJob(legacy.id);
  assert.equal(used?.usedSlotId, 'b');
  assert.equal(used?.usedAccountRef, 'b@example.com');
  assert.equal(used?.usedFallback, true);
});

test('Tinggi 1: queue plan matches API/UI effectivePlan; shared workspace never parks on stored Free', () => {
  const data = { accountSlots: [slot('a', 'a@example.com', true), slot('b', 'b@example.com', false)] };
  // Stored workspace.plan Free would reject the second slot; the shared
  // super-admin production queue uses the effective (Business) plan.
  assert.equal(queuePlanId({ workspacePlan: 'FREE', sharedProductionWorkspace: true }), 'BUSINESS');
  assert.equal(queueFlowSlotConstraint(data, 'main',
    { workspacePlan: 'FREE', sharedProductionWorkspace: true }).ok, true);
  assert.equal(queueFlowSlotConstraint(data, 'main',
    { account: { role: 'super_admin', plan: 'FREE', planUntil: null } }).ok, true);
  // Ordinary users keep their own/workspace plan, expiry included.
  assert.equal(queuePlanId({ workspacePlan: 'FREE' }), 'FREE');
  assert.equal(queueFlowSlotConstraint(data, 'main', { workspacePlan: 'FREE' }).ok, false);
  assert.equal(queueFlowSlotConstraint(data, 'main',
    { account: { role: 'user', plan: 'FREE', planUntil: null } }).ok, false);
  assert.equal(queuePlanId({ account: { role: 'user', plan: 'BUSINESS', planUntil: 1 } }, 2), 'FREE');
  assert.equal(queueFlowSlotConstraint(data, 'main',
    { account: { role: 'user', plan: 'BUSINESS', planUntil: null } }).ok, true);
});

test('T5: affinity requires machine, bound machine/profile, and active or allowed fallback account', () => {
  const constraint = {
    slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main',
    machine: 'VM-1', profileRef: 'sesi-a', allowFallback: false, fallbackSlots: [],
  };
  assert.deepEqual(slotAffinity(constraint, { flowAccounts: ['a@example.com'] }),
    { ok: false, reason: 'machine_required' });
  assert.deepEqual(slotAffinity(constraint, { machine: 'VM-2', flowAccounts: ['a@example.com'] }),
    { ok: false, reason: 'machine_mismatch' }, 'bound machine must match');
  assert.deepEqual(slotAffinity(constraint, { machine: 'VM-1', flowAccounts: ['other@example.com'] }),
    { ok: false, reason: 'account_not_detected' });
  assert.deepEqual(slotAffinity(constraint, { machine: 'VM-1', flowAccounts: ['A@Example.com'] }),
    { ok: false, reason: 'profile_not_detected' },
    'profileRef-bound slot: a bare account listing never serves, the window pair is mandatory');
  assert.deepEqual(slotAffinity({ ...constraint, profileRef: undefined },
    { machine: 'VM-1', flowAccounts: ['A@Example.com'] }),
    { ok: true, via: 'active' }, 'unbound slot: account-only report still serves');
  assert.deepEqual(slotAffinity(constraint, {
    machine: 'VM-1', flowProfiles: [{ accountRef: 'a@example.com', profileRef: 'sesi-b' }],
  }), { ok: false, reason: 'profile_not_detected' }, 'reported profile pair must match the bound window');
  assert.deepEqual(slotAffinity({ ...constraint, profileRef: 'session-a' }, {
    machine: 'VM-1', flowProfiles: [{ accountRef: 'a@example.com', profileRef: 'sesi-a', machine: 'VM-1' }],
  }), { ok: true, via: 'active' }, 'legacy session-a names the same window as sesi-a');
  const withFallback = {
    ...constraint, allowFallback: true,
    fallbackSlots: [{ slotId: 'b', accountRef: 'b@example.com', machine: 'VM-1' }],
  };
  assert.deepEqual(slotAffinity(withFallback, { machine: 'VM-1', flowAccounts: ['b@example.com'] }),
    { ok: false, reason: 'account_not_detected' },
    'active is profile-bound and no window pairs were reported: fallback must not take the job either');
  // Same-machine fallback only, and only once the active account is
  // detected HERE with a known balance below the job: a fallback-only
  // machine (active account not detected here) never claims, however
  // ready the fallback is — no claim-then-park cycle.
  assert.deepEqual(slotAffinity({ ...withFallback, profileRef: undefined },
    { machine: 'VM-1', flowAccounts: ['b@example.com'] }),
    { ok: false, reason: 'account_not_detected' },
    'fallback alone on this machine never claims');
  assert.deepEqual(slotAffinity(withFallback, {
    machine: 'VM-1',
    flowProfiles: [
      { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 5 },
      { accountRef: 'b@example.com', profileRef: 'sesi-b', credits: 90 },
    ],
  }, { creditsNeeded: 24 }),
    { ok: true, via: 'fallback' },
    'active detected here, healthy, proven insufficient: same-machine fallback serves');
  assert.deepEqual(slotAffinity({ ...withFallback, allowFallback: false },
    { machine: 'VM-1', flowAccounts: ['b@example.com'] }),
    { ok: false, reason: 'account_not_detected' }, 'fallback account alone never claims without consent');
});

test('Kritis 2: expired running job is swept on the slot claim path, flag on, and never re-rendered', t => {
  freshDb(t);
  process.env.ASIKO_ACCOUNT_SLOTS = 'internal';
  const job = createConnectorJob('44444444-4444-4444-8444-444444444444', 8, '720p', ['sesi-a']);
  const t0 = 2_000_000;
  assert.equal(claimConnectorJobById(job.id, t0)?.id, job.id);
  const constraint = {
    slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main',
    machine: 'VM-1', profileRef: 'sesi-a', allowFallback: false, fallbackSlots: [],
  };
  assert.equal(attachSlotConstraint(job.id, constraint), true);
  assert.equal(getConnectorJob(job.id)?.slotMachine, 'VM-1', 'machine constraint stored on the job');
  assert.equal(getConnectorJob(job.id)?.slotProfileRef, 'sesi-a', 'profileRef constraint stored on the job');
  assert.equal(heartbeatConnectorJob(job.id, t0), true);
  assert.equal(getConnectorJob(job.id)?.state, 'running');
  // Connector dies mid-render: the slot claim scan sweeps it like legacy.
  assert.deepEqual(listClaimableConnectorJobs(t0 + CLAIM_MS, 100), []);
  const after = getConnectorJob(job.id);
  assert.deepEqual([after?.state, after?.error], ['failed', 'render_interrupted']);
  assert.equal(claimConnectorJob(t0 + CLAIM_MS + 1), undefined, 'not handed out again');
  assert.equal(sweepExpiredConnectorJobs(t0 + CLAIM_MS + 2), 0, 'sweep is idempotent');
});

test('Kritis 3: charged job cannot wait, resume, or release to queued; it fails for review', t => {
  freshDb(t);
  process.env.ASIKO_ACCOUNT_SLOTS = 'internal';
  const constraint = { slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main', allowFallback: false, fallbackSlots: [] };
  const mk = (draft: string) => createConnectorJob(draft, 8, '720p', ['sesi-a']);

  const waited = mk('55555555-5555-4555-8555-555555555555');
  claimConnectorJobById(waited.id);
  recordBilling(waited.id, { charged: 24, estimated: 24 });
  assert.equal(waitConnectorJob(waited.id, 'active_flow_slot_insufficient', constraint), false);
  assert.deepEqual([getConnectorJob(waited.id)?.state, getConnectorJob(waited.id)?.error],
    ['failed', 'render_interrupted'], 'charged wait is terminal/review, not waiting');

  const resumed = mk('66666666-6666-4666-8666-666666666666');
  claimConnectorJobById(resumed.id);
  assert.equal(waitConnectorJob(resumed.id, 'active_flow_slot_insufficient', constraint), true);
  recordBilling(resumed.id, { charged: 24, estimated: 24 });
  assert.equal(resumeWaitingSlotJob(resumed.id, constraint), false);
  assert.deepEqual([getConnectorJob(resumed.id)?.state, getConnectorJob(resumed.id)?.error],
    ['failed', 'render_interrupted'], 'charged waiting job never resumes to queued');

  const resumedAll = mk('77777777-7777-4777-8777-777777777777');
  claimConnectorJobById(resumedAll.id);
  assert.equal(waitConnectorJob(resumedAll.id, 'active_flow_slot_not_ready', constraint), true);
  // Charge recorded only in the billing JSON (column cleared) still counts.
  recordBilling(resumedAll.id, { charged: 10, estimated: 24 });
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE connector_job SET credits_charged=NULL WHERE id=?').run(resumedAll.id);
  db.close();
  assert.equal(resumeWaitingSlotJobs(constraint), 0);
  assert.equal(getConnectorJob(resumedAll.id)?.state, 'failed');

  const released = mk('88888888-8888-4888-8888-888888888888');
  claimConnectorJobById(released.id);
  recordBilling(released.id, { charged: 24, estimated: 24 });
  assert.equal(releaseConnectorJob(released.id), false);
  assert.deepEqual([getConnectorJob(released.id)?.state, getConnectorJob(released.id)?.error],
    ['failed', 'render_interrupted'], 'charged claimed job never releases to queued');
  assert.equal(claimConnectorJob(), undefined, 'none of the charged jobs render again');

  const abandoned = mk('abababab-abab-4aba-8aba-abababababab');
  const t0 = 5_000_000;
  claimConnectorJobById(abandoned.id, t0);
  recordBilling(abandoned.id, { charged: 24, estimated: 24 });
  assert.equal(sweepExpiredConnectorJobs(t0 + CLAIM_MS - 1), 0, 'live claim left alone');
  assert.equal(sweepExpiredConnectorJobs(t0 + CLAIM_MS), 1, 'expired charged claim swept');
  assert.deepEqual([getConnectorJob(abandoned.id)?.state, getConnectorJob(abandoned.id)?.error],
    ['failed', 'render_interrupted']);
});

test('Tinggi 5: insufficient waits back off in tiers and keep the sequence across resume', t => {
  freshDb(t);
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(n => slotWaitRetryMs('active_flow_slot_insufficient', n)),
    [60_000, 120_000, 300_000, 600_000, 900_000, 900_000]);
  assert.equal(slotWaitRetryMs('no_active_flow_slot', 9), 60_000, 'user-action waits stay flat');
  const constraint = { slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main', allowFallback: false, fallbackSlots: [] };
  const job = createConnectorJob('99999999-9999-4999-8999-999999999999', 8, '720p', ['sesi-a']);
  const t0 = 3_000_000;
  claimConnectorJobById(job.id, t0);
  assert.equal(waitConnectorJob(job.id, 'active_flow_slot_insufficient', constraint, undefined, t0), true);
  assert.equal(getConnectorJob(job.id)?.slotWaitAttempts, 1);
  assert.deepEqual(listWaitingSlotJobs(t0 + 59_999).map(j => j.id), [], 'not due before the first tier');
  assert.deepEqual(listWaitingSlotJobs(t0 + 60_000).map(j => j.id), [job.id]);
  assert.equal(reparkWaitingSlotJob(job.id, 'active_flow_slot_insufficient', 'main', t0 + 60_000), true);
  assert.equal(getConnectorJob(job.id)?.slotWaitAttempts, 2);
  assert.deepEqual(listWaitingSlotJobs(t0 + 60_000 + 119_999).map(j => j.id), [], 'second tier is 2 minutes');
  assert.deepEqual(listWaitingSlotJobs(t0 + 180_000).map(j => j.id), [job.id]);
  // Resume (reconciliation) keeps attempts; parking again continues tiers.
  assert.equal(resumeWaitingSlotJob(job.id, constraint, t0 + 180_000), true);
  claimConnectorJobById(job.id, t0 + 180_000);
  assert.equal(waitConnectorJob(job.id, 'active_flow_slot_insufficient', constraint, undefined, t0 + 180_000), true);
  assert.equal(getConnectorJob(job.id)?.slotWaitAttempts, 3);
  assert.deepEqual(listWaitingSlotJobs(t0 + 180_000 + 299_999).map(j => j.id), [], 'third tier is 5 minutes');
  // Explicit activation resume resets the sequence.
  assert.equal(resumeWaitingSlotJobs(constraint, t0 + 480_000), 1);
  assert.equal(getConnectorJob(job.id)?.slotWaitAttempts, 0);
});

test('claim scan can see past the first 20 candidates', t => {
  freshDb(t);
  for (let n = 0; n < 25; n++) {
    createConnectorJob(`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, 8, '720p', ['sesi-a']);
  }
  assert.equal(listClaimableConnectorJobs(Date.now(), 20).length, 20);
  assert.equal(listClaimableConnectorJobs(Date.now(), 100).length, 25,
    'route scans 100 so other-machine jobs cannot starve later candidates');
});

test('rollback flag off releases waiting jobs; charged waiting fails instead of re-entering legacy queue', t => {
  freshDb(t);
  const constraint = {
    slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main',
    machine: 'VM-1', profileRef: 'sesi-a', allowFallback: false, fallbackSlots: [],
  };
  const plain = createConnectorJob('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 8, '720p', ['sesi-a']);
  claimConnectorJobById(plain.id);
  assert.equal(waitConnectorJob(plain.id, 'active_flow_slot_insufficient', constraint), true);
  const charged = createConnectorJob('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 8, '720p', ['sesi-a']);
  claimConnectorJobById(charged.id);
  assert.equal(waitConnectorJob(charged.id, 'active_flow_slot_insufficient', constraint), true);
  recordBilling(charged.id, { charged: 24, estimated: 24 });

  delete process.env.ASIKO_ACCOUNT_SLOTS;
  assert.deepEqual(reconcileWaitingSlotJobs(), { released: 1, resumed: 0, waiting: 0 });
  const released = getConnectorJob(plain.id);
  assert.equal(released?.state, 'queued');
  assert.deepEqual([released?.slotId, released?.slotMachine, released?.slotProfileRef], [null, null, null],
    'rollback clears the whole constraint');
  assert.deepEqual([getConnectorJob(charged.id)?.state, getConnectorJob(charged.id)?.error],
    ['failed', 'render_interrupted'], 'charged job is not released to render again');
});

test('Tinggi 5: draft gone past the bound fails terminally instead of re-parking forever', t => {
  freshDb(t);
  process.env.ASIKO_ACCOUNT_SLOTS = 'internal';
  const constraint = { slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main', allowFallback: false, fallbackSlots: [] };
  const job = createConnectorJob('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 8, '720p', ['sesi-a']);
  const t0 = 4_000_000;
  claimConnectorJobById(job.id, t0);
  assert.equal(waitConnectorJob(job.id, 'no_active_flow_slot', constraint, undefined, t0), true);
  // No workspace/draft in this database: transient at first, keeps waiting.
  assert.deepEqual(reconcileWaitingSlotJobs(t0 + 60_000), { released: 0, resumed: 0, waiting: 1 });
  assert.equal(getConnectorJob(job.id)?.state, 'waiting');
  // Past the 24h bound it terminates with a clear reason, same row.
  assert.deepEqual(reconcileWaitingSlotJobs(t0 + DRAFT_MISSING_TERMINAL_MS),
    { released: 0, resumed: 0, waiting: 0 });
  assert.deepEqual([getConnectorJob(job.id)?.state, getConnectorJob(job.id)?.error],
    ['failed', 'draft_not_found']);
  const fresh = ensureConnectorJob('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 8, '720p', ['sesi-a']);
  assert.notEqual(fresh?.id, job.id, 'a fresh job can be created after the terminal failure');
  assert.equal(getConnectorJob(fresh!.id)?.state, 'queued');
});
