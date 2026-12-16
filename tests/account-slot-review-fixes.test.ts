import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { activateSlot, legacySlotId, slotsOf, type AccountSlot } from '../src/lib/account-slots';
import { bindSlot, patchSlot } from '../src/lib/account-slot-status';
import { accountSlotsAccess } from '../src/lib/account-slot-queue';
import { reconcileWaitingSlotJobs } from '../src/lib/account-slot-reconcile';
import {
  claimConnectorJob, claimConnectorJobById, clearSlotConstraint, createConnectorJob,
  getConnectorJob, listClaimableConnectorJobs, releaseConnectorJob, resumeWaitingSlotJob,
  waitConnectorJob,
} from '../src/lib/connector-jobs';
import { workspaceSchema } from '../src/lib/workspace-data';

const now = '2026-12-16T03:35:00.000Z';
const slot = (id: string, accountRef: string, extra: Partial<AccountSlot> = {}): AccountSlot => ({
  id, platform: 'flow', label: accountRef, businessProfileId: 'main', accountRef,
  active: false, createdAt: now, updatedAt: now, ...extra,
});
function freshDb(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-slot-fix-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.ASKO_DB_PATH = join(dir, 'test.sqlite');
}

test('K1: legacy ids/labels are schema-safe and round-trip through workspace schema', () => {
  const longEmail = `${'a'.repeat(70)}+tag@example-domain.com`;
  const slots = slotsOf({
    profiles: [{ id: 'main', name: 'x'.repeat(120), tiktokAccountId: 'open id/with+special@chars' }],
    flowAccounts: [{ email: longEmail, credits: 50, updatedAt: now, status: 'CONNECTED' }],
  });
  assert.equal(slots[0].id, legacySlotId('flow', longEmail));
  assert.ok(slots.every(item => item.label.length <= 80));
  const parsed = workspaceSchema.safeParse({
    profile: { name: 'Toko', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' },
    drafts: [], accountSlots: slots, accountSlotTombstones: [slots[0].id],
  });
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? '' : parsed.error.issues));
});

test('T2: new legacy accounts merge in; tombstoned legacy never resurrects', () => {
  const base = {
    profiles: [{ id: 'main', name: 'Utama' }],
    flowAccounts: [
      { email: 'old@example.com', credits: 1, updatedAt: now },
      { email: 'new@example.com', credits: 50, updatedAt: now },
    ],
  };
  const stored = [slot('slot-1', 'old@example.com', { active: true })];
  const merged = slotsOf({ ...base, accountSlots: stored });
  assert.deepEqual(merged.map(item => item.accountRef).sort(), ['new@example.com', 'old@example.com']);
  const empty = slotsOf({ ...base, accountSlots: [], accountSlotTombstones: [
    legacySlotId('flow', 'old@example.com'), legacySlotId('flow', 'new@example.com')] });
  assert.deepEqual(empty, [], 'intentionally empty + tombstones stays empty');
});

test('T1: flag gates API/UI access by mode and role', () => {
  assert.deepEqual(accountSlotsAccess({}, 'super_admin'), { mode: 'off', allowed: false });
  assert.deepEqual(accountSlotsAccess({ ASIKO_ACCOUNT_SLOTS: 'internal' }, 'user'), { mode: 'internal', allowed: false });
  assert.deepEqual(accountSlotsAccess({ ASIKO_ACCOUNT_SLOTS: 'internal' }, 'super_admin'), { mode: 'internal', allowed: true });
  assert.deepEqual(accountSlotsAccess({ ASIKO_ACCOUNT_SLOTS: 'on' }, 'user'), { mode: 'on', allowed: true });
});

test('T3: empty slot binds to a detected account; duplicates refused', () => {
  const empty = slot('slot-empty', '', { accountRef: undefined, active: true });
  const bound = bindSlot([empty], 'slot-empty',
    { accountRef: 'A@Example.com', machine: 'VM-1', profileRef: 'sesi-a' }, now);
  assert.equal(bound.ok, true);
  if (bound.ok) {
    assert.equal(bound.slots[0].accountRef, 'a@example.com');
    assert.equal(bound.slots[0].machine, 'VM-1');
    assert.equal(bound.slots[0].profileRef, 'sesi-a');
  }
  const dup = bindSlot([empty, slot('slot-2', 'a@example.com')], 'slot-empty', { accountRef: 'a@example.com' });
  assert.deepEqual(dup, { ok: false, code: 'duplicate_account' });
});

test('T8: downgrade activation needs an explicit retention choice', () => {
  const slots = [slot('a', 'a@example.com', { active: true }), slot('b', 'b@example.com'), slot('c', 'c@example.com')];
  assert.deepEqual(activateSlot(slots, 'b', now, 'FREE'), { ok: false, code: 'slot_limit_downgrade' });
  const kept = activateSlot(slots, 'b', now, 'FREE', ['b']);
  assert.equal(kept.ok, true);
  if (kept.ok) {
    assert.equal(kept.slots.find(item => item.id === 'b')?.active, true);
    assert.equal(kept.slots.find(item => item.id === 'b')?.planRetained, true);
    assert.equal(kept.slots.find(item => item.id === 'a')?.planRetained, false);
    assert.deepEqual(activateSlot(kept.slots, 'a', now, 'FREE'), { ok: false, code: 'slot_limit_downgrade' });
  }
  const patched = patchSlot(slots, { id: 'c', active: true, retainSlotIds: ['c'] }, now, 'FREE');
  assert.equal(patched.ok, true);
});

test('T4/T5/T6/T7: claim-by-id, release to another machine, waiting reconcile and flag rollback', t => {
  freshDb(t);
  const job = createConnectorJob('33333333-3333-4333-8333-333333333333', 8, '720p', ['sesi-a']);
  assert.deepEqual(listClaimableConnectorJobs().map(item => item.id), [job.id]);
  assert.equal(claimConnectorJobById(job.id)?.id, job.id);
  assert.equal(claimConnectorJobById(job.id), undefined, 'second machine cannot win the same row');
  assert.equal(releaseConnectorJob(job.id), true, 'machine without the account releases it');
  assert.equal(getConnectorJob(job.id)?.state, 'queued');
  assert.equal(claimConnectorJob()?.id, job.id);
  const constraint = { slotId: 'a', accountRef: 'a@example.com', businessProfileId: 'main', allowFallback: false, fallbackSlots: [] };
  assert.equal(waitConnectorJob(job.id, 'active_flow_slot_insufficient', constraint), true);
  assert.equal(getConnectorJob(job.id)?.state, 'waiting');
  // Rollback: flag off releases waiting jobs to the legacy queue, constraint cleared.
  delete process.env.ASKO_ACCOUNT_SLOTS;
  assert.deepEqual(reconcileWaitingSlotJobs(), { released: 1, resumed: 0, waiting: 0 });
  const released = getConnectorJob(job.id);
  assert.equal(released?.state, 'queued');
  assert.equal(released?.slotId, null);
  // Resume one waiting job as the same row with a new constraint.
  assert.equal(claimConnectorJob()?.id, job.id);
  assert.equal(waitConnectorJob(job.id, 'active_flow_slot_not_ready', constraint), true);
  assert.equal(resumeWaitingSlotJob(job.id, { ...constraint, slotId: 'b', accountRef: 'b@example.com' }), true);
  assert.equal(getConnectorJob(job.id)?.slotId, 'b');
  assert.equal(claimConnectorJob()?.id, job.id);
  assert.equal(clearSlotConstraint(job.id), true);
  assert.equal(getConnectorJob(job.id)?.slotAccountRef, null);
});
