import assert from 'node:assert/strict';
import test from 'node:test';
import { azkaStatusView } from '../src/lib/azka-status-view';
import { productionBlockers } from '../src/lib/production-health';

// Popup status PC mode azka (perintah Cak 2026-12-25): clean di HP —
// mesin/lane tidak aktif disembunyikan, kegagalan lama tidak jadi blok
// merah panjang, status utama satu baris + lane azka + stok Diana +
// jadwal berikutnya + satu alasan menunggu bahasa polos.
const NOW = Date.parse('2026-12-25T03:00:00.000Z'); // 10.00 WIB
const item = (change: Record<string, unknown>) => ({
  draftId: 'd-' + Math.random(), scheduledAt: '2026-12-25T05:30:00.000Z', // 12.30 WIB
  state: 'queued', reason: null, title: 'Mukena Safwah', profileName: 'Diana',
  account: '@diana.livina', ...change,
});
const status = (change: Record<string, unknown> = {}) => ({
  azka: { enabled: true, healthy: true, detail: 'Lane azka siap.', todayScenes: 12, updatedAt: NOW - 60_000 },
  queue: [
    item({ state: 'ready', scheduledAt: '2026-12-25T02:00:00.000Z' }), // 09.00 WIB hari ini
    item({ state: 'rendering' }),
    item({ state: 'queued', scheduledAt: '2026-12-25T08:00:00.000Z' }), // 15.00 WIB
    item({ state: 'queued', scheduledAt: '2026-12-25T13:00:00.000Z' }), // 20.00 WIB
    item({ state: 'failed', retry: true, title: 'Gagal lama', scheduledAt: '2026-12-24T13:00:00.000Z' }),
    item({ state: 'skipped', title: 'Dilewati lama', scheduledAt: '2026-12-24T08:00:00.000Z' }),
  ],
  machines: [
    { machine: 'VM-POSTING', fresh: true, busy: false },
    { machine: 'DESKTOP-BASI', fresh: false, busy: false, reportedAt: NOW - 3 * 86_400_000 },
    { machine: 'MESIN-LAMA', fresh: false, busy: false, reportedAt: NOW - 30 * 86_400_000 },
  ],
  worker: { posting: false },
  ...change,
});

test('popup azka: hanya mesin segar tampil, Desktop basi dan mesin lama disembunyikan', () => {
  const view = azkaStatusView(status(), NOW);
  assert.deepEqual(view.visibleMachines.map(machine => machine.machine), ['VM-POSTING']);
  assert.match(view.postingLine, /VM-POSTING/);
  assert.doesNotMatch(JSON.stringify(view), /DESKTOP-BASI|MESIN-LAMA/);
});

test('popup azka: status utama satu baris, lane + scene hari ini, stok Diana 5 slot, jadwal berikutnya', () => {
  const view = azkaStatusView(status(), NOW);
  assert.equal(view.headline, 'Azka sedang membuat video');
  assert.equal(view.tone, 'busy');
  assert.match(view.laneLine, /sehat|sibuk/i);
  assert.match(view.laneLine, /12 scene hari ini/);
  assert.match(view.stockLine, /Diana/);
  assert.match(view.stockLine, /1 siap/);
  assert.match(view.stockLine, /slot hari ini 4\/5/);
  assert.match(view.nextLine, /12\.30 WIB/);
  for (const line of [view.headline, view.laneLine, view.postingLine, view.stockLine, view.nextLine])
    assert.ok(!line.includes('\n'), 'satu baris: ' + line);
});

test('popup azka: kegagalan lama bukan blok merah, cukup satu alasan menunggu polos', () => {
  const view = azkaStatusView(status(), NOW);
  assert.equal(view.failedCount, 1);
  assert.equal(view.skippedCount, 1);
  assert.ok(view.waitingLine === null || !/Gagal lama|Dilewati lama/.test(view.waitingLine),
    'judul kegagalan lama tidak memenuhi popup');
});

test('popup azka: lane tidak sehat jadi alasan menunggu utama', () => {
  const view = azkaStatusView(status({
    azka: { enabled: true, healthy: false, detail: 'Rem biaya harian lane azka tercapai.', todayScenes: 300, updatedAt: NOW },
  }), NOW);
  assert.equal(view.tone, 'warn');
  assert.match(view.headline, /perlu perhatian/);
  assert.match(view.waitingLine ?? '', /Rem biaya harian/);
});

test('popup azka: connector posting basi disebut polos, bukan mesin Flow', () => {
  const view = azkaStatusView(status({ machines: [{ machine: 'DESKTOP-BASI', fresh: false, busy: false }] }), NOW);
  assert.deepEqual(view.visibleMachines, []);
  assert.match(view.postingLine, /belum melapor segar/);
  assert.doesNotMatch(view.postingLine, /Flow|kredit/i);
});

test('health mode azka: blocker render Flow lama tidak muncul, blocker posting tetap', () => {
  const blockers = productionBlockers({
    now: NOW,
    queue: [
      { draftId: 'a', scheduledAt: new Date(NOW + 3600_000).toISOString(), state: 'queued', reason: null, title: 'Mukena', profileId: 'diana', profileName: 'Diana', account: '@diana.livina' },
      { draftId: 'b', scheduledAt: new Date(NOW + 3600_000).toISOString(), state: 'post_failed', reason: 'caption_not_set', title: 'Gamis', profileId: 'diana', profileName: 'Diana', account: '@diana.livina' },
    ],
    lastReportAt: null,
    credits: [0, 0],
    workerError: 'flow_not_ready',
    azka: { enabled: true, healthy: true, detail: 'siap', updatedAt: NOW, todayScenes: 3 },
    signedOut: [
      { kind: 'flow', account: 'lama@example.com' },
      { kind: 'tiktok', account: 'diana.livina', profileId: 'diana', profileName: 'Diana' },
    ],
  });
  const keys = blockers.map(blocker => blocker.key);
  assert.ok(!keys.some(key => key.startsWith('pc-offline')), 'tidak ada PC mati untuk render');
  assert.ok(!keys.some(key => key.startsWith('flow-')), 'tidak ada blocker kredit Flow');
  assert.ok(!keys.some(key => key.startsWith('worker-error')), 'tidak ada error worker Flow');
  assert.ok(!keys.some(key => key.startsWith('signed-out:flow')), 'akun Flow keluar tidak ditampilkan');
  assert.ok(keys.some(key => key.startsWith('signed-out:tiktok')), 'TikTok keluar tetap urgent (posting)');
  assert.ok(keys.some(key => key.startsWith('post-stopped')), 'posting berhenti tetap tampil');
});

test('popup azka: paket + sisa masa, worker sibuk, sukses/gagal hari ini dari API resmi', () => {
  const view = azkaStatusView(status({
    azka: {
      enabled: true, healthy: true, detail: 'siap', todayScenes: 12, updatedAt: NOW,
      account: {
        aktif: true, paket: 'API 1 Hari 1 worker', berlakuSampai: NOW + 30 * 3600_000,
        sibuk: true, sumberProses: 'api', namaKunci: 'ASIKO Diana',
        hariIni: { total: 15, sukses: 12, gagal: 2, proses: 1 },
      },
      dailyCap: 300, capacityLeftScenes: 288, estimatedVideosLeft: 96,
    },
  }), NOW);
  assert.match(view.packageLine ?? '', /API 1 Hari 1 worker/);
  assert.match(view.packageLine ?? '', /sisa 1 hari 6 jam/);
  assert.match(view.todayLine ?? '', /12 sukses · 2 gagal · 1 proses/);
  assert.match(view.laneLine, /scene 12\/300/);
  assert.match(view.laneLine, /perkiraan sisa ±96 video/);
  assert.equal(view.packageWarn, false);
  assert.doesNotMatch(JSON.stringify(view), /kunci-tes|Bearer/);
});

test('popup azka: paket berakhir <12 jam peringatan jelas', () => {
  const view = azkaStatusView(status({
    azka: {
      enabled: true, healthy: true, detail: 'siap', todayScenes: 3, updatedAt: NOW,
      account: { aktif: true, paket: 'API 1 Hari 1 worker', berlakuSampai: NOW + 5 * 3600_000, sibuk: false },
      dailyCap: 300, capacityLeftScenes: 297, estimatedVideosLeft: 99,
    },
  }), NOW);
  assert.equal(view.packageWarn, true);
  assert.match(view.packageLine ?? '', /sisa 5 jam/);
  assert.match(view.waitingLine ?? '', /berakhir.*12 jam|perpanjang/i);
});
