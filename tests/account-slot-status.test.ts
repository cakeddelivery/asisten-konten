import assert from 'node:assert/strict';
import test from 'node:test';
import type { AccountSlot } from '../src/lib/account-slots';
import { combinedSlotStatus, createEmptySlot, createSlotBody, patchSlot, patchSlotBody } from '../src/lib/account-slot-status';

const now = '2026-12-16T03:00:00.000Z';
const slot = (over: Partial<AccountSlot>): AccountSlot => ({
  id: 'slot:1', platform: 'flow', label: 'Flow utama', businessProfileId: 'main',
  accountRef: 'a@example.com', active: true, allowFallback: false,
  credits: 50, creditsReadAt: now, createdAt: now, updatedAt: now, ...over,
});
const report = (over: Record<string, unknown> = {}) => ({
  machine: 'VM-18-187-ubuntu', reportedAt: Date.parse(now), fresh: true,
  profiles: [{ id: 'sesi-a', account: 'a@example.com', credits: 42,
    accounts: [{ account: 'a@example.com', credits: 42 }, { account: 'b@example.com', credits: null }] }],
  worker: { renderer: true, busy: false }, ...over,
});

test('combined status: live Flow credits win, unreadable and missing accounts are named', () => {
  const view = combinedSlotStatus({
    slots: [slot({}), slot({ id: 'slot:2', label: 'Flow cadangan', accountRef: 'b@example.com', active: false }),
      slot({ id: 'slot:3', label: 'Flow hilang', accountRef: 'c@example.com', active: false })],
    planId: 'PRO', reports: [report()],
  });
  assert.equal(view.slots[0].status, 'siap');
  assert.equal(view.slots[0].credits, 42);
  assert.equal(view.slots[0].liveMachine, 'VM-18-187-ubuntu');
  assert.equal(view.slots[1].status, 'kredit_belum_terbaca');
  assert.equal(view.slots[2].status, 'kedaluwarsa');
  assert.deepEqual(view.limits.flow, { used: 3, limit: 3 });
  assert.equal(view.machines[0].fresh, true);
});

test('a stale machine stays visible as terputus instead of hiding behind a fresh one', () => {
  const view = combinedSlotStatus({
    slots: [slot({ machine: 'VM-18-187-ubuntu' })], planId: 'FREE',
    reports: [report({ fresh: false }), report({ machine: 'DESKTOP', profiles: [] })],
  });
  assert.equal(view.slots[0].status, 'terputus');
  assert.deepEqual(view.machines.map(m => [m.machine, m.fresh]), [['VM-18-187-ubuntu', false], ['DESKTOP', true]]);
});

test('empty slot needs login; TikTok status follows the known account', () => {
  const view = combinedSlotStatus({
    slots: [slot({ accountRef: undefined, credits: undefined }),
      slot({ id: 'slot:t', platform: 'tiktok', label: 'TikTok toko', accountRef: 'open-1', credits: undefined })],
    planId: 'BASIC', reports: [report()],
    tiktokAccounts: [{ openId: 'open-1', username: 'toko', status: 'expired' }],
  });
  assert.equal(view.slots[0].status, 'perlu_login');
  assert.equal(view.slots[1].status, 'kedaluwarsa');
  assert.equal(view.slots[1].handle, '@toko');
});

test('create/patch enforce plan limits, one active, and Flow-only fallback', () => {
  const created = createEmptySlot([], { platform: 'flow', label: 'Flow utama', businessProfileId: 'main' }, 'FREE', 'slot:new', now);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.slots[0].active, true);
  assert.deepEqual(createEmptySlot(created.slots, { platform: 'flow', label: 'Lagi', businessProfileId: 'main' }, 'FREE', 'slot:2', now),
    { ok: false, code: 'slot_limit' });
  const patched = patchSlot([slot({}), slot({ id: 'slot:2', accountRef: 'b@example.com', active: false })],
    { id: 'slot:2', active: true, allowFallback: true }, now);
  assert.equal(patched.ok, true);
  if (patched.ok) assert.deepEqual(patched.slots.map(s => [s.id, s.active, s.allowFallback]),
    [['slot:1', false, false], ['slot:2', true, true]]);
  assert.deepEqual(patchSlot([slot({ platform: 'tiktok' })], { id: 'slot:1', allowFallback: true }, now),
    { ok: false, code: 'fallback_flow_only' });
});

test('request bodies refuse cookie/session/token fields', () => {
  assert.equal(createSlotBody.safeParse({ platform: 'flow', label: 'X', businessProfileId: 'main', cookie: 'secret' }).success, false);
  assert.equal(createSlotBody.safeParse({ platform: 'flow', label: 'X', businessProfileId: 'main', sessionId: 'secret' }).success, false);
  assert.equal(patchSlotBody.safeParse({ id: 'slot:1', label: 'Baru', token: 'secret' }).success, false);
  assert.equal(patchSlotBody.safeParse({ id: 'slot:1' }).success, false);
});
