import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverAccounts, mergeScannedAccounts } from '../connector/flow-accounts.mjs';
import { sanitizeConnectorReport } from '../src/lib/connector-jobs';
import { scanIsStale, scanProgressText } from '../src/components/pc-status';
import { parseInput } from '../src/lib/remote-screen';

test('status panel cannot overflow at 1920/1366/390 viewports', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');
  assert.match(css, /\.pc-pop\{box-sizing:border-box;width:420px;max-width:calc\(100dvw - 24px\);overflow-x:hidden/);
  assert.match(css, /\.pc-pop \*\{min-width:0;max-width:100%\}/);
  // Regression: max-width:100% on .pc-pop itself caps it at the chip width.
  assert.doesNotMatch(css, /\.pc-pop,\.pc-pop \*\{[^}]*max-width:100%/);
  assert.match(css, /\.pc-pop-list p\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,1\.25fr\)/);
  assert.match(css, /\.pc-pop \.text-link\{display:inline;white-space:normal;overflow-wrap:anywhere\}/);
  for (const viewport of [1920, 1366, 390]) {
    const panel = viewport <= 760 ? viewport - 24 : Math.min(420, viewport - 24);
    if (viewport > 760) assert.equal(panel, 420, 'desktop panel stays a comfortable 420px');
    assert.ok(panel <= viewport - 24, `panel ${panel} fits ${viewport}`);
    assert.ok(panel - 32 > 0, 'inner content width positive');
  }
});

test('scan progress shows per-account progress, stale timeout, and cancel state', () => {
  const now = Date.parse('2026-12-17T04:50:00.000Z');
  assert.match(scanProgressText({ state: 'scanning', done: 3, currentAccount: 'a@example.com', updatedAt: '2026-12-17T04:49:30.000Z' }, now), /3 akun selesai.*a@example\.com/);
  const stale = { state: 'scanning' as const, done: 3, updatedAt: '2026-12-17T04:48:00.000Z' };
  assert.equal(scanIsStale(stale, now), true);
  assert.match(scanProgressText(stale, now), /timeout.*batalkan lalu pindai ulang/i);
  assert.match(scanProgressText({ state: 'timeout', currentAccount: 'b@example.com' }, now), /timeout di b@example\.com.*tidak dianggap live/);
  assert.match(scanProgressText({ state: 'cancelled' }, now), /dibatalkan/);
  assert.deepEqual(parseInput({ type: 'scan_cancel' }), { type: 'scan_cancel' });
});

test('report sanitize keeps scan progress and per-account timeout reason', () => {
  const clean = sanitizeConnectorReport({ machine: 'VM-1', profiles: [{
    id: 'vps-1', status: 'READY', account: 'a@example.com', credits: null,
    scanProgress: { state: 'timeout', startedAt: '2026-12-17T04:40:00.000Z', updatedAt: '2026-12-17T04:41:00.000Z',
      done: 2, total: 60, currentAuthUser: 2, currentAccount: 'b@example.com', reason: 'scan_timeout',
      results: [{ authUser: 2, account: 'b@example.com', state: 'timeout', reason: 'scan_timeout' }] },
    accounts: [{ account: 'a@example.com', credits: 50, creditsReadAt: '2026-12-17T01:00:00.000Z', scanState: 'scan_timeout', scanReason: 'scan_timeout' }],
  }] });
  const profile = clean.profiles[0] as Record<string, any>;
  assert.equal(profile.scanProgress.state, 'timeout');
  assert.equal(profile.scanProgress.results[0].reason, 'scan_timeout');
  assert.equal(profile.accounts[0].scanReason, 'scan_timeout');
});

test('timeout/cancelled partial scan keeps old balance read-time, never re-stamped', () => {
  const previous = [{ account: 'a@example.com', credits: 50, creditsReadAt: '2026-12-17T01:00:00.000Z' }];
  const [merged] = mergeScannedAccounts(previous,
    [{ account: 'a@example.com', credits: null, scanState: 'scan_timeout', scanReason: 'scan_timeout' }]);
  assert.equal(merged.credits, 50);
  assert.equal(merged.creditsReadAt, '2026-12-17T01:00:00.000Z');
  assert.equal(merged.scanReason, 'scan_timeout');
});

test('discoverAccounts stops on cancel and per-account timeout with progress', async () => {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify([{ id: 'tab1', type: 'page', url: 'https://flow.google.com/u/9/?hl=en', webSocketDebuggerUrl: 'ws://127.0.0.1:1/' }]));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const cancelled: unknown[] = [];
    assert.deepEqual(await discoverAccounts(port, { shouldStop: () => true, onProgress: p => cancelled.push(p) }), []);
    assert.equal((cancelled[0] as { state: string }).state, 'cancelled');
    const progress: { state: string; reason?: string | null }[] = [];
    const found = await discoverAccounts(port, { accountTimeoutMs: 10, onProgress: p => progress.push(p) });
    assert.deepEqual(found, []);
    assert.ok(progress.some(p => p.state === 'timeout' && p.reason === 'scan_timeout'), JSON.stringify(progress));
  } finally { server.close(); }
});
