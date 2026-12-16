import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { accountSlotMode, accountSlotsEnabled, flowSlotConstraint } from '../src/lib/account-slot-queue';
import {
  attachSlotConstraint, claimConnectorJob, createConnectorJob, ensureConnectorJob,
  getConnectorJob, recordSlotUse, resumeWaitingSlotJobs, waitConnectorJob,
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
