import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { productionCheckSummary } from '../src/components/pc-status';
import { sanitizeConnectorReport } from '../src/lib/connector-jobs';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

// 2026-12-21 live: 5 Mukena (15.00/20.00/tomorrow) all "Menunggu
// storyboard/QC scene: Scene Hook", 0 running, VM reported ready with a
// fresh 50-credit account. PR #111 gated canStoryboard on !cycle and
// !updateInFlight; a slow VPS scan/refresh cycle can run back-to-back so
// no 15 s worker tick ever lands in a gap, and the old Desktop then steals
// scenes after its bounded wait and infra-fails them.
test('storyboard claim window terjamin sesudah cycle scan/refresh', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /STORYBOARD_CLAIM_WINDOW_MS = 25_000/);
  assert.match(connector, /Date\.now\(\) - lastCycleEndedAt < STORYBOARD_CLAIM_WINDOW_MS/);
  assert.match(connector, /lastCycleEndedAt = lastCycle/);
  // Manual scan pressed by the owner still runs at once.
  assert.match(connector, /refresh\(true, \{ manual: true \}\)/);
  // Update check/download touches no Flow tab: it must not block drawing.
  assert.match(connector, /function storyboardBlockReason\(\)/);
  assert.match(connector, /if \(cycle\) return "scanning"/);
  assert.doesNotMatch(connector, /const canStoryboard = \(\) =>[^;]*updateInFlight/);
  assert.match(connector, /storyboardBlocked: storyboardBlockReason\(\)/);
});

test('Desktop lama gagal infra: bounded wait di-arm ulang, mesin update dapat jendela berikutnya', () => {
  const route = read('src/app/api/connector/jobs/route.ts');
  assert.match(route, /'infra' in saved && saved\.infra && saved\.machine/);
  assert.match(route, /!machineBriefActive\(claimant\)/);
  assert.match(route, /priorityWaits\.delete\(key\)/);
  const store = read('src/lib/storyboard-store.ts');
  assert.match(store, /infra: true as const,\n\s+machine: scene\.machine/);
});

test('panel tidak bilang siap menunggu saat gerbang storyboard tertutup', () => {
  const status = {
    queue: [{ draftId: 'd1', scheduledAt: '2026-12-21T13:00:00.000Z', state: 'queued',
      reason: 'storyboard_pending', detail: 'Scene Hook — nama produk sedang digambar', title: 'Mukena' }],
    machines: [
      { machine: 'VM-18-187-ubuntu', profiles: 1, renderer: true, busy: false, fresh: true,
        flowReady: true, storyboardBlocked: 'scanning' },
      { machine: 'DESKTOP-TU2JAL8', profiles: 1, renderer: true, busy: false, fresh: true, flowReady: true },
    ],
  } as never;
  const check = productionCheckSummary(status);
  assert.deepEqual(check.readyIdleMachines, ['DESKTOP-TU2JAL8']);
  assert.match(check.storyboardBlockedMachines.join(' '), /VM-18-187-ubuntu storyboard tertahan \(scan akun Flow\)/);
});

test('sanitizer laporan hanya menerima kode storyboardBlocked dikenal', () => {
  const clean = sanitizeConnectorReport({ machine: 'VM-18-187-ubuntu', profiles: [], tiktok: [],
    worker: { running: true, storyboardBlocked: 'scanning' } }) as { worker?: Record<string, unknown> };
  assert.equal(clean.worker?.storyboardBlocked, 'scanning');
  const foreign = sanitizeConnectorReport({ machine: 'VM-18-187-ubuntu', profiles: [], tiktok: [],
    worker: { running: true, storyboardBlocked: 'cookie-session-secret' } }) as { worker?: Record<string, unknown> };
  assert.equal(foreign.worker?.storyboardBlocked, undefined);
});

test('versi connector naik agar VPS auto-update mengambil perbaikan', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
});
