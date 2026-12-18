import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  FLOW_SCAN_EVERY_MS, flowScanDecision, flowScanEveryMs, flowScanStaggerMs,
  oldestBalanceReadAt,
} from '../connector/flow-scan-schedule.mjs';
import { mergeScannedAccounts } from '../connector/flow-accounts.mjs';
import { sanitizeConnectorReport } from '../src/lib/connector-jobs';
import { autoScanText, flowAccountsOf } from '../src/components/pc-status';

const now = Date.parse('2026-12-18T09:32:00.000Z');

test('auto-scan runs every 5 minutes on every connector, env can only shorten it', () => {
  assert.equal(FLOW_SCAN_EVERY_MS, 300_000);
  assert.equal(flowScanEveryMs({}), 300_000);
  assert.equal(flowScanEveryMs({ ASKO_CONNECTOR_RESCAN_MS: '900000' }), 300_000,
    'a stale env value cannot stretch the owner 5-minute cadence back to 15');
  assert.equal(flowScanEveryMs({ ASKO_CONNECTOR_RESCAN_MS: '120000' }), 120_000);
  assert.equal(flowScanEveryMs({ ASKO_CONNECTOR_RESCAN_MS: 'garbage' }), 300_000);
  // Stagger stays under a minute so each machine still scans ~every 5 min.
  for (const name of ['VM-18-187-ubuntu', 'DESKTOP-TU2JAL8', 'default'])
    assert.ok(flowScanStaggerMs(name) < 60_000, name);
  assert.notEqual(flowScanStaggerMs('VM-18-187-ubuntu'), flowScanStaggerMs('DESKTOP-TU2JAL8'));
});

test('scan is due 5 minutes after the last scan START, not after a balance read', () => {
  const last = now - 4 * 60_000;
  assert.equal(flowScanDecision({ now, lastScanAt: last }).action, 'idle');
  assert.equal(flowScanDecision({ now: last + 300_000, lastScanAt: last }).action, 'scan');
  assert.equal(flowScanDecision({ now, lastScanAt: 0 }).action, 'scan', 'never scanned: scan now');
  const idle = flowScanDecision({ now, lastScanAt: last, staggerMs: 30_000 });
  assert.equal(idle.nextAt, last + 330_000);
});

test('render/posting/controlling/maintenance/guard defer with a reason and a 30s retry', () => {
  const due = { now, lastScanAt: now - 600_000 };
  for (const [patch, reason] of [
    [{ rendering: true }, 'rendering'],
    [{ posting: true }, 'posting'],
    [{ controlling: true }, 'controlling'],
    [{ maintenanceBusy: true }, 'maintenance'],
    [{ scanning: true }, 'scanning'],
    [{ held: true }, 'resource_held'],
  ] as const) {
    const decision = flowScanDecision({ ...due, ...patch });
    assert.equal(decision.action, 'wait', reason);
    assert.equal(decision.reason, reason);
    assert.equal(decision.retryMs, 30_000, 'deferred scan retries soon, not next interval');
  }
  // Swap-only hold: active balance only, full scan waits for the guard.
  const swap = flowScanDecision({ ...due, held: true, swapOnlyHeld: true });
  assert.equal(swap.action, 'active-only');
  assert.equal(swap.reason, 'swap_only_held');
  // Busy wins over swap-only: never touch the tab during a render.
  assert.equal(flowScanDecision({ ...due, held: true, swapOnlyHeld: true, rendering: true }).action, 'wait');
});

test('connector wires the 5-minute schedule, persisted start, and yield-to-production', () => {
  const connector = readFileSync(new URL('../connector/connector.mjs', import.meta.url), 'utf8');
  assert.match(connector, /flowScanEveryMs\(\)/);
  assert.doesNotMatch(connector, /ASKO_CONNECTOR_RESCAN_MS \|\| 900_000/);
  assert.match(connector, /p\.lastAutoScanAt = new Date\(lastScan\)\.toISOString\(\)/);
  assert.doesNotMatch(connector, /scanProgress\?\.updatedAt \?\? p\.scannedAt/,
    'active-balance read time must not postpone the full scan');
  assert.match(connector, /shouldStop: \(\) => generation !== scanGeneration \|\| Date\.now\(\) - startedAt > SCAN_WINDOW_TIMEOUT_MS \|\| isRendering\(\) \|\| isPosting\(\)/);
  assert.match(connector, /autoScan: \{ \.\.\.autoScanState/);
  assert.match(connector, /rescan\(true\)/, 'release/recovery scans bypass cadence, guards still apply');
});

test('remembered balance is never re-stamped as freshly read', () => {
  const previous = [{ account: 'a@example.com', credits: 50, creditsReadAt: '2026-12-18T08:52:00.000Z' }];
  // Scan found the account but could not read a new balance.
  const [merged] = mergeScannedAccounts(previous, [
    { account: 'a@example.com', credits: null, scanState: 'credits_unreadable', scanReason: 'credits_not_shown', scannedAt: '2026-12-18T09:32:00.000Z' },
  ]);
  assert.equal(merged.credits, 50);
  assert.equal(merged.creditsReadAt, '2026-12-18T08:52:00.000Z');
  // A scan row carrying the remembered figure + its original read time
  // (knownFresh path) keeps that time through the merge.
  const [kept] = mergeScannedAccounts(previous, [
    { account: 'a@example.com', credits: 50, creditsReadAt: '2026-12-18T08:52:00.000Z', scanState: 'ready' },
  ]);
  assert.equal(kept.creditsReadAt, '2026-12-18T08:52:00.000Z');
  const flowAccounts = readFileSync(new URL('../connector/flow-accounts.mjs', import.meta.url), 'utf8');
  assert.match(flowAccounts, /rememberedReadAt \?\? new Date\(\)\.toISOString\(\)/);
  assert.match(flowAccounts, /FLOW_BALANCE_FRESH_MS/);
  assert.doesNotMatch(flowAccounts, /< 15 \* 60_000/);
});

test('same account is one row in merge and in the dashboard panel', () => {
  const merged = mergeScannedAccounts([], [
    { account: 'A@example.com', authUser: 0, credits: null },
    { account: 'a@example.com', authUser: 3, credits: 50, creditsReadAt: '2026-12-18T09:30:00.000Z' },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].credits, 50);

  const views = flowAccountsOf({ profiles: [
    { id: 'VM-18-187-ubuntu/vps-1', machine: 'VM-18-187-ubuntu', fresh: true, status: 'READY', credits: 50,
      account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 50, creditsReadAt: new Date(now - 60_000).toISOString(), scanState: 'ready' }] },
    { id: 'default/vps-1', machine: 'default', fresh: false, status: 'READY', credits: 50,
      account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 50, creditsReadAt: new Date(now - 3600_000).toISOString(), scanState: 'ready' }] },
    { id: 'VM-18-187-ubuntu/vps-1', machine: 'VM-18-187-ubuntu', fresh: true, status: 'READY', credits: 20,
      account: 'b@example.com',
      accounts: [{ account: 'b@example.com', credits: 20, creditsReadAt: new Date(now - 1800_000).toISOString(), scanState: 'ready' }] },
  ] } as never);
  assert.equal(views.length, 2, 'stale-machine duplicate is not a second row');
  assert.equal(views[0].machine, 'VM-18-187-ubuntu');
  assert.equal(views[0].stale, false);
  assert.match(views[1].note, /saldo belum segar; pindai otomatis tiap 5 menit/);
});

test('auto-scan state survives the report allowlist and reads in owner words', () => {
  const clean = sanitizeConnectorReport({
    machine: 'VM-18-187-ubuntu', profiles: [],
    autoScan: { everyMs: 300_000, lastAt: '2026-12-18T09:27:00.000Z', nextAt: '2026-12-18T09:32:30.000Z',
      state: 'deferred', reason: 'rendering', oldestBalanceReadAt: '2026-12-18T08:52:00.000Z', secret: 'x' },
  }) as Record<string, unknown>;
  const autoScan = clean.autoScan as Record<string, unknown>;
  assert.equal(autoScan.state, 'deferred');
  assert.equal(autoScan.reason, 'rendering');
  assert.equal(autoScan.secret, undefined);
  assert.match(autoScanText(autoScan as never, now), /ditunda: sedang merender/);
  assert.match(autoScanText({ everyMs: 300_000, state: 'done', lastAt: '2026-12-18T09:27:00.000Z',
    nextAt: '2026-12-18T09:32:00.000Z', oldestBalanceReadAt: '2026-12-18T08:52:00.000Z' }, now),
    /otomatis tiap 5 menit.*saldo tertua/);
  assert.equal(oldestBalanceReadAt([
    { creditsReadAt: '2026-12-18T09:30:00.000Z' }, { creditsReadAt: '2026-12-18T08:52:00.000Z' }, {},
  ]), Date.parse('2026-12-18T08:52:00.000Z'));
});
