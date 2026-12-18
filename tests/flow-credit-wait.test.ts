import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluateResources, resourceGuardConfig } from '../connector/resource-guard.mjs';
import { slotWaitRetryMs } from '../src/lib/connector-jobs';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const GiB = 1024 ** 3;

test('swap at 80,5% after a scan does not hold render/refresh; thrashing still holds', () => {
  const base = {
    ramTotalBytes: 4 * GiB, ramAvailableBytes: 1500 * 1024 * 1024,
    swapTotalBytes: 2 * GiB, diskTotalBytes: 60 * GiB, diskFreeBytes: 20 * GiB,
    openWindows: 1, activeWindows: 0,
  };
  // Screenshot 2026-12-17 21.34 WIB: swap 80,5% held new work while the
  // auto-scan had just loaded Chrome through 10 accounts.
  const afterScan = evaluateResources(
    { ...base, swapFreeBytes: Math.round(2 * GiB * 0.195) }, resourceGuardConfig({}));
  assert.equal(afterScan.swap.usedPercent, 80.5);
  assert.equal(afterScan.held, false, 'swap 80,5% alone must not lock scan/render');
  const thrashing = evaluateResources(
    { ...base, ramAvailableBytes: 300 * 1024 * 1024, swapFreeBytes: 20 * 1024 * 1024 },
    resourceGuardConfig({}));
  assert.equal(thrashing.held, true, 'real thrashing still holds');
});

test('swap-only hold does not block the balance refresh (no scan/render mutual lock)', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /heldReasons\.every\(reason => reason\.code === "swap_used_high"\)/);
  assert.match(connector, /closeDuplicateFlowTabs/);
});

test('openProject: showcase links excluded, dead links fall through, real CDP click, any tab', () => {
  const flow = read('connector/flow-accounts.mjs');
  assert.match(flow, /introducing\|meet the\|explore\|example/);
  assert.match(flow, /proyek tidak terbuka, coba berikutnya/);
  assert.match(flow, /Input\.dispatchMouseEvent/);
  assert.match(flow, /closeDuplicateFlowTabs/);
  assert.match(flow, /deadline = Math\.min\(Math\.max\(deadline, Date\.now\(\) \+ 45_000\), deadlineAt\)/);
  assert.match(flow, /SCAN_ACCOUNT_TIMEOUT_MS = 90_000/);
  // Balance patterns both orders, not only "50 credits".
  assert.match(flow, /credits\?/);
});

test('unreadable/insufficient balance parks waiting, never a permanent render failure', () => {
  const worker = read('connector/connector-worker.mjs');
  assert.match(worker, /new Error\("flow_balance_wait"\), \{ fail: true, wait: true, charged: 0 \}/);
  assert.doesNotMatch(worker, /if \(!profile\) throw Object\.assign\(new Error\("no_profile"\)/);
  const renderer = read('connector/flow-renderer.mjs');
  assert.match(renderer, /!Number\.isFinite\(flow\.credits_remaining\)\)\s*\n\s*throw fail\("flow_balance_wait"/);
  const route = read('src/app/api/connector/jobs/route.ts');
  assert.match(route, /'flow_balance_wait'/);
  // Tiered backoff, not a one-minute hammer.
  assert.equal(slotWaitRetryMs('flow_balance_wait', 1), 60_000);
  assert.equal(slotWaitRetryMs('flow_balance_wait', 3), 300_000);
  assert.equal(slotWaitRetryMs('flow_balance_wait', 9), 900_000);
});
