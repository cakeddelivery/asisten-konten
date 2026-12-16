import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error connector modules are plain .mjs without type declarations
import { evaluateResources, resourceGuardConfig } from '../connector/resource-guard.mjs';
import { normalizeConnectorResources, resourceSummary } from '../src/lib/connector-resources';
import { combinedSlotStatus } from '../src/lib/account-slot-status';

const GiB = 1024 ** 3;
const healthy = {
  ramTotalBytes: 4 * GiB, ramAvailableBytes: 2 * GiB,
  swapTotalBytes: 2 * GiB, swapFreeBytes: 2 * GiB,
  diskTotalBytes: 60 * GiB, diskFreeBytes: 20 * GiB,
  openWindows: 2, activeWindows: 1,
};

test('healthy 4 GB machine is not held and reports its readings', () => {
  const result = evaluateResources(healthy, resourceGuardConfig({}));
  assert.equal(result.held, false);
  assert.equal(result.ram.usedPercent, 50);
  assert.equal(result.swap.usedPercent, 0);
  assert.equal(result.openWindows, 2);
  assert.equal(result.maxActiveWindows, 1);
});

test('swap thrashing and low available RAM hold new work with plain reasons', () => {
  const result = evaluateResources({
    ...healthy, ramAvailableBytes: 300 * 1024 * 1024, swapFreeBytes: 20 * 1024 * 1024,
  }, resourceGuardConfig({}));
  assert.equal(result.held, true);
  assert.deepEqual(result.reasons.map((item: { code: string }) => item.code),
    ['ram_available_low', 'swap_used_high']);
  assert.match(result.reason, /Pekerjaan yang sedang jalan tidak dihentikan/);
});

test('disk pressure and too many active windows hold; env thresholds tune them', () => {
  const tight = { ...healthy, diskFreeBytes: 900 * 1024 * 1024, activeWindows: 2 };
  assert.equal(evaluateResources(tight, resourceGuardConfig({})).held, true);
  const tuned = resourceGuardConfig({
    ASKO_DISK_FREE_MIN_GB: '0.1', ASKO_DISK_USED_MAX_PERCENT: '99', ASKO_MAX_ACTIVE_WINDOWS: '2',
  });
  assert.equal(evaluateResources(tight, tuned).held, false);
  assert.equal(evaluateResources(tight, resourceGuardConfig({ ASKO_RESOURCE_GUARD: '0' })).held, false,
    'guard off never holds, readings still reported');
});

test('missing readings never hold work by themselves (old platforms)', () => {
  const result = evaluateResources({}, resourceGuardConfig({}));
  assert.equal(result.held, false);
  assert.equal(result.ram.usedPercent, null);
});

test('old connector reports without resources normalize to undefined', () => {
  assert.equal(normalizeConnectorResources(undefined), undefined);
  assert.equal(normalizeConnectorResources(null), undefined);
  assert.equal(resourceSummary(undefined), undefined);
});

test('combined status keeps a held machine visible next to a healthy one', () => {
  const held = evaluateResources({ ...healthy, swapFreeBytes: 0 }, resourceGuardConfig({}));
  const view = combinedSlotStatus({
    slots: [], planId: 'PRO',
    reports: [
      { machine: 'VM-18-187-ubuntu', reportedAt: 1000, fresh: true, profiles: [], resources: held },
      { machine: 'DESKTOP-TU2JAL8', reportedAt: 1000, fresh: true, profiles: [] },
    ],
  });
  assert.equal(view.machines[0].held, true);
  assert.match(view.machines[0].resourceReason ?? '', /Swap terpakai 100%/);
  assert.match(view.machines[0].resourceSummary ?? '', /RAM 50%/);
  assert.equal(view.machines[1].held, false, 'old report without resources is not held');
  assert.equal(view.machines[1].resources, null);
});
