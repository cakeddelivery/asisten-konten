import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluateResources, resourceGuardConfig } from '../connector/resource-guard.mjs';
import { HELD_UPDATE_COOLDOWN_MS, maintenanceOnlyWhileHeld } from '../connector/guard-recovery.mjs';
import { productionCheckSummary, queueWaitReason } from '../src/components/pc-status';

const GiB = 1024 ** 3;
const base = {
  ramTotalBytes: 4 * GiB, ramAvailableBytes: 2 * GiB,
  swapTotalBytes: 2 * GiB, swapFreeBytes: Math.round(2 * GiB * 0.08), // swap 92%
  diskTotalBytes: 60 * GiB, diskFreeBytes: 20 * GiB,
};

test('swap 92% with healthy RAM does not hold work (VPS 2026-12-18: RAM 50% used)', () => {
  const result = evaluateResources(base, resourceGuardConfig({}));
  assert.equal(result.swap.usedPercent, 92);
  assert.equal(result.held, false, 'swap occupancy alone is not thrashing');
});

test('swap 92% with RAM pressure still holds; unreadable RAM fails safe', () => {
  const pressured = evaluateResources(
    { ...base, ramAvailableBytes: 400 * 1024 * 1024 }, resourceGuardConfig({}));
  assert.equal(pressured.held, true);
  assert.ok(pressured.reasons.some((r: { code: string }) => r.code === 'swap_used_high'));
  const unknown = evaluateResources(
    { ...base, ramAvailableBytes: undefined, ramTotalBytes: 0 }, resourceGuardConfig({}));
  assert.equal(unknown.held, true, 'no RAM evidence keeps the fail-safe hold');
});

test('held-update cooldown is 15 minutes so a fix deploy reaches a held VPS', () => {
  assert.equal(HELD_UPDATE_COOLDOWN_MS, 15 * 60_000);
  const now = Date.now();
  assert.deepEqual(maintenanceOnlyWhileHeld({ held: true, now, lastHeldUpdateAt: now - 16 * 60_000 }),
    ['disk', 'update']);
  assert.deepEqual(maintenanceOnlyWhileHeld({ held: true, now, lastHeldUpdateAt: now - 60_000 }),
    ['disk']);
});

test('panel: ready schedule_retry counts as waiting, ready-idle and held machines named', () => {
  const status = {
    queue: [
      { draftId: 'gamis', scheduledAt: '2026-12-18T08:00:00Z', state: 'ready', reason: 'schedule_retry', title: 'Gamis' },
      { draftId: 'tas', scheduledAt: '2026-12-18T13:00:00Z', state: 'ready', reason: 'schedule_retry', title: 'Tas' },
    ],
    machines: [
      { machine: 'DESKTOP-TU2JAL8', profiles: 1, renderer: true, busy: false, fresh: true, flowReady: true },
      { machine: 'VM-18-187-ubuntu', profiles: 1, renderer: true, busy: false, fresh: true, resources: { held: true } },
    ],
  } as never;
  const check = productionCheckSummary(status);
  assert.equal(check.scheduleRetry, 2);
  assert.deepEqual(check.readyIdleMachines, ['DESKTOP-TU2JAL8']);
  assert.deepEqual(check.heldMachines, ['VM-18-187-ubuntu']);
  assert.match(check.waiting ?? '', /penjadwalan TikTok/);
  assert.match(queueWaitReason((status as { queue: never[] }).queue[0]) ?? '', /penjadwalan TikTok/);
});

test('Flow new home: Create video card and Projects chip are reachable, scan capped', () => {
  const flow = readFileSync(new URL('../connector/flow-accounts.mjs', import.meta.url), 'utf8');
  assert.match(flow, /create\|buat\)\\\\s\+\(video\|film\)/, 'Create video card finder');
  assert.match(flow, /homeIds/, 'home-feed showcase ids excluded from candidates');
  assert.match(flow, /triedIds/, 'dead project links tried once, no recursion trap');
  assert.doesNotMatch(flow, /return openProject\(port, authUser/, 'no recursive openProject');
  assert.match(flow, /deadlineAt/, 'global scan deadline caps per-account extension');
  assert.match(flow, /knownFresh/, 'fresh balances skip the project open');
  const connector = readFileSync(new URL('../connector/connector.mjs', import.meta.url), 'utf8');
  assert.match(connector, /refresh\(decision\.action === \"scan\" \? \(force \? true : 'batch'\) : false\)/, 'swap-only auto-rescan is active-only refresh, not a full force scan');
  assert.match(connector, /tabFreeSubset/, 'disk+update maintenance does not queue behind a scan');
});
