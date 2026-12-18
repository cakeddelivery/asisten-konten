import assert from 'node:assert/strict';
import test from 'node:test';
import { createResourceGuard, evaluateResources, parseWindowsPageFileUsage, readResources, resourceGuardConfig } from '../connector/resource-guard.mjs';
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
  assert.match(result.reason ?? '', /Pekerjaan yang sedang jalan tidak dihentikan/);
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

// --- Review PR #59, Sedang 5: empty env, stale snapshot, hysteresis/cooldown ---

test('empty or blank env values fall back to defaults, not the strictest threshold', () => {
  const empty = resourceGuardConfig({
    ASKO_RAM_AVAILABLE_MIN_MB: '', ASKO_RAM_USED_MAX_PERCENT: '  ',
    ASKO_SWAP_USED_MAX_PERCENT: '', ASKO_DISK_FREE_MIN_GB: '',
    ASKO_DISK_USED_MAX_PERCENT: '', ASKO_MAX_ACTIVE_WINDOWS: '',
  });
  assert.deepEqual(empty, resourceGuardConfig({}));
  assert.equal(evaluateResources(healthy, empty).held, false,
    'a healthy machine with blank env tuning is not held');
  assert.equal(resourceGuardConfig({ ASKO_RAM_AVAILABLE_MIN_MB: 'bukan-angka' }).ramAvailableMinBytes,
    resourceGuardConfig({}).ramAvailableMinBytes);
});

test('hysteresis: a held machine must clear thresholds by a margin', () => {
  // 600 MiB available clears the 512 MiB hold threshold but not the 640 MiB
  // clear margin, so a previously held machine stays held.
  const borderline = { ...healthy, ramAvailableBytes: 600 * 1024 * 1024 };
  assert.equal(evaluateResources(borderline, resourceGuardConfig({})).held, false);
  assert.equal(evaluateResources(borderline, resourceGuardConfig({}), { wasHeld: true }).held, true);
  const clear = { ...healthy, ramAvailableBytes: 700 * 1024 * 1024 };
  assert.equal(evaluateResources(clear, resourceGuardConfig({}), { wasHeld: true }).held, false);
});

test('snapshot expiry is fail-safe with an explicit stale reason; disabled guard never holds', () => {
  let now = 1_000_000;
  const guard = createResourceGuard({ maxAgeMs: 60_000, cooldownMs: 30_000, now: () => now });
  assert.equal(guard.held(), true, 'no snapshot yet: fail-safe, not fail-open');
  assert.equal(guard.current().reasons[0].code, 'resource_snapshot_missing');
  assert.equal(guard.wasHeldForHysteresis(), false, 'missing snapshot is not a resource hold');

  const fresh = evaluateResources({ ...healthy, checkedAt: new Date(now).toISOString() },
    resourceGuardConfig({}));
  guard.update(fresh);
  assert.equal(guard.held(), false);

  now += 61_000; // refresh keeps failing: the old snapshot expires instead of living forever
  assert.equal(guard.held(), true);
  assert.equal(guard.current().reasons[0].code, 'resource_snapshot_stale');
  assert.match(guard.current().reason, /basi/);

  const disabled = createResourceGuard({ enabled: false, now: () => now });
  assert.equal(disabled.held(), false, 'ASKO_RESOURCE_GUARD=0 never holds, even with no snapshot');
});

test('cooldown: a held machine stays held for the minimum hold, then releases', () => {
  let now = 2_000_000;
  const guard = createResourceGuard({ maxAgeMs: 600_000, cooldownMs: 30_000, now: () => now });
  const at = (reading: Record<string, unknown>) => evaluateResources(
    { ...reading, checkedAt: new Date(now).toISOString() }, resourceGuardConfig({}));

  guard.update(at({ ...healthy, swapFreeBytes: 0 }));
  assert.equal(guard.held(), true);
  assert.equal(guard.wasHeldForHysteresis(), true);

  now += 15_000; // first clear reading: cooldown runs from here, not from hold start
  guard.update(at(healthy));
  assert.equal(guard.held(), true);
  assert.equal(guard.current().reasons[0].code, 'swap_used_high');

  now += 16_000; // 31 s since the hold began but only 16 s of clear readings: still held
  assert.equal(guard.held(), true, 'cooldown counts clear readings, not hold age');

  now += 15_000; // 31 s of clear readings: releases
  assert.equal(guard.held(), false);
});


// --- Review PR #59, Tinggi 7: env 0/false, future/stale snapshot, Windows ---

test('ASKO_RESOURCE_GUARD=false/off/no disables; threshold 0/false disables only that check', () => {
  for (const value of ['0', 'false', 'FALSE', 'off', 'no']) {
    assert.equal(resourceGuardConfig({ ASKO_RESOURCE_GUARD: value }).enabled, false, value);
    assert.equal(evaluateResources({ ...healthy, swapFreeBytes: 0 },
      resourceGuardConfig({ ASKO_RESOURCE_GUARD: value })).held, false, value);
  }
  assert.equal(resourceGuardConfig({ ASKO_RESOURCE_GUARD: 'true' }).enabled, true);
  assert.equal(resourceGuardConfig({}).enabled, true);
  // 0 is "disable this check", never the strictest threshold.
  const noRamFloor = resourceGuardConfig({ ASKO_RAM_AVAILABLE_MIN_MB: '0', ASKO_RAM_USED_MAX_PERCENT: 'false' });
  assert.equal(evaluateResources({ ...healthy, ramAvailableBytes: 10 * 1024 * 1024 }, noRamFloor).held, false);
  const noSwap = resourceGuardConfig({ ASKO_SWAP_USED_MAX_PERCENT: '0' });
  assert.equal(evaluateResources({ ...healthy, swapFreeBytes: 0 }, noSwap).held, false);
  const noDisk = resourceGuardConfig({ ASKO_DISK_FREE_MIN_GB: '0', ASKO_DISK_USED_MAX_PERCENT: 'off' });
  assert.equal(evaluateResources({ ...healthy, diskFreeBytes: 0 }, noDisk).held, false);
  const noWindowCap = resourceGuardConfig({ ASKO_MAX_ACTIVE_WINDOWS: '0' });
  assert.equal(evaluateResources({ ...healthy, activeWindows: 5 }, noWindowCap).held, false);
  // Other checks still hold when one is disabled.
  assert.equal(evaluateResources({ ...healthy, swapFreeBytes: 0 }, noRamFloor).held, true);
});

test('future-dated snapshot is stale; invalid update never returns old not-held view', () => {
  let now = 3_000_000;
  const guard = createResourceGuard({ maxAgeMs: 60_000, cooldownMs: 0, now: () => now });
  const at = (offsetMs: number, reading: Record<string, unknown> = healthy) => evaluateResources(
    { ...reading, checkedAt: new Date(now + offsetMs).toISOString() }, resourceGuardConfig({}));

  guard.update(at(0));
  assert.equal(guard.held(), false);
  // A failed refresh invalidates the healthy snapshot instead of returning it.
  const failed = guard.update(null);
  assert.equal(failed.held, true);
  assert.equal(failed.reasons[0].code, 'resource_snapshot_stale');
  guard.update(at(0));
  assert.equal(guard.held(), false);
  assert.equal(guard.fail().held, true, 'fail() is the same fail-safe');

  // Future-dated clear snapshot does not release / count as fresh.
  guard.update(at(10 * 60_000));
  assert.equal(guard.held(), true);
  assert.equal(guard.current().stale, true);
  // Small clock skew is tolerated.
  guard.update(at(2_000));
  assert.equal(guard.held(), false);

  // Monotonic: an older clear reading cannot release a newer hold.
  now += 20_000;
  guard.update(at(0, { ...healthy, swapFreeBytes: 0 }));
  assert.equal(guard.held(), true);
  guard.update(at(-10_000));
  assert.equal(guard.held(), true, 'delayed clear snapshot is ignored');
});

test('windows pagefile usage parses and holds on swap pressure; unreadable pagefile is unknown', async () => {
  assert.deepEqual(parseWindowsPageFileUsage('{"AllocatedBaseSize":4096,"CurrentUsage":3800}'),
    { swapTotalBytes: 4096 * 1024 * 1024, swapFreeBytes: 296 * 1024 * 1024 });
  assert.deepEqual(parseWindowsPageFileUsage(
    '[{"AllocatedBaseSize":2048,"CurrentUsage":2048},{"AllocatedBaseSize":2048,"CurrentUsage":0}]'),
    { swapTotalBytes: 4096 * 1024 * 1024, swapFreeBytes: 2048 * 1024 * 1024 });
  assert.equal(parseWindowsPageFileUsage('bukan json'), null);
  assert.equal(parseWindowsPageFileUsage('{}'), null);

  const execOk = (_file: string, _args: string[], _opts: unknown, cb: (e: Error | null, out: string) => void) =>
    cb(null, '{"AllocatedBaseSize":4096,"CurrentUsage":4096}');
  const heldWin = await readResources({ platform: 'win32', execFileImpl: execOk, env: {} });
  assert.equal(heldWin.swap.usedPercent, 100);
  assert.equal(heldWin.held, true, 'near-total pagefile holds like Linux swap');

  const execFail = (_file: string, _args: string[], _opts: unknown, cb: (e: Error | null, out: string) => void) =>
    cb(new Error('powershell missing'), '');
  const unknownWin = await readResources({ platform: 'win32', execFileImpl: execFail, env: {} });
  assert.equal(unknownWin.swap.totalBytes, null, 'unreadable pagefile reported unknown, not zero');
  assert.equal(unknownWin.swap.usedPercent, null);
});

test('idle windows are reported separately from active production windows', () => {
  const result = evaluateResources({ ...healthy, openWindows: 3, activeWindows: 1 },
    resourceGuardConfig({}));
  assert.equal(result.openWindows, 3);
  assert.equal(result.activeWindows, 1);
  assert.equal(result.idleWindows, 2);
  assert.equal(result.held, false, 'idle windows alone do not hold; they are shed while held');
});
