import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { machineVersionRow, machineVersionRows, webVersionText } from '../src/lib/version-info';
import { commitFromEnv, commitFromGitDir } from '../src/lib/web-version-server';

const bundle = { release: 2026121901, hash: 'abc123', briefVersion: 'audit-19des-v23' };
const now = Date.parse('2026-12-19T02:43:00.000Z'); // 09.43 WIB

test('VPS versi terbaru: badge, brief, laporan, alasan jelas', () => {
  const row = machineVersionRow({
    machine: 'VM-18-187-ubuntu', fresh: true, reportedAt: now - 60_000,
    release: 2026121901, briefVersion: 'audit-19des-v23', version: 'abc123',
    update: { state: 'current', toRelease: 2026121901 },
  }, bundle, now);
  assert.equal(row.label, 'VPS (VM-18-187-ubuntu)');
  assert.equal(row.state, 'latest');
  assert.equal(row.badge, 'Versi terbaru');
  assert.match(row.reportedText, /09\.42 WIB \(baru saja\)/);
  assert.match(row.reason, /sudah versi terbaru/);
});

test('Desktop lama: alasan PC Windows manual, produksi tidak bergantung PC', () => {
  const row = machineVersionRow({
    machine: 'DESKTOP-TU2JAL8', fresh: true, reportedAt: now - 5 * 60_000,
    release: 2026121702, briefVersion: 'storyboard-thumbnail-qc-v3',
  }, bundle, now);
  assert.equal(row.state, 'behind');
  assert.equal(row.badge, 'Belum naik');
  assert.match(row.reason, /PC Windows belum memakai supervisor auto-update: salin perintah update connector PC di bawah ini sekali/);
  assert.match(row.reason, /2026121901/);
  assert.match(row.reason, /VPS fallback/);
});

test('VPS belum naik: waiting_idle / failed / tanpa lane disebut alasannya', () => {
  const base = { machine: 'VM-18-187-ubuntu', fresh: true, reportedAt: now, release: 2026121813 };
  assert.match(machineVersionRow({ ...base, update: { state: 'waiting_idle', toRelease: 2026121901 } }, bundle, now).reason,
    /menunggu pekerjaan \(render\/posting\) selesai/);
  assert.match(machineVersionRow({ ...base, update: { state: 'failed', note: 'server tidak menjawab cek versi' } }, bundle, now).reason,
    /pembaruan connector gagal: server tidak menjawab cek versi; dicoba lagi otomatis, jangan restart berulang/);
  assert.match(machineVersionRow(base, bundle, now).reason,
    /pembaruan otomatis VPS menunggu perawatan\/scan selesai/);
  // Lane bilang current tapi server sudah lebih baru: jangan klaim terbaru.
  const current = machineVersionRow({ ...base, update: { state: 'current', toRelease: 2026121813 } }, bundle, now);
  assert.equal(current.state, 'behind');
  assert.match(current.reason, /cek pembaruan berikutnya/);
});

test('Laporan basi dan versi belum terbaca tidak diklaim terbaru', () => {
  const stale = machineVersionRow({
    machine: 'VM-18-187-ubuntu', fresh: false, reportedAt: now - 3 * 3600_000,
    release: 2026121901, briefVersion: 'audit-19des-v23',
  }, bundle, now);
  assert.equal(stale.state, 'stale');
  assert.match(stale.reason, /laporannya basi/);
  assert.match(stale.reportedText, /3 jam lalu/);
  const unknown = machineVersionRow({ machine: 'VM-18-187-ubuntu', fresh: true, reportedAt: now }, bundle, now);
  assert.equal(unknown.state, 'unknown');
  assert.match(unknown.reason, /belum melapor versinya/);
});

test('Mesin pensiun >7 hari tidak tampil; web text menyebut commit/rilis/brief', () => {
  const rows = machineVersionRows([
    { machine: 'default', fresh: false, reportedAt: now - 14 * 86_400_000, release: 1 },
    { machine: 'VM-18-187-ubuntu', fresh: true, reportedAt: now, release: 2026121901 },
  ], bundle, now);
  assert.deepEqual(rows.map(row => row.machine), ['VM-18-187-ubuntu']);
  assert.match(webVersionText({
    commit: '98a2d27', commitSource: 'git', connectorRelease: 2026121901,
    briefVersion: 'audit-19des-v23', bundleHash: 'abc123',
  }), /Web Asiko: commit 98a2d27 · connector terbaru di server rilis 2026121901 · brief audit-19des-v23 · hash bundle abc123/);
  assert.match(webVersionText({
    commit: null, commitSource: 'unknown', connectorRelease: null, briefVersion: null, bundleHash: null,
  }), /commit tidak tercatat di server/);
});

test('HEAD web: env menang, lalu .git/HEAD ref/packed-refs, unknown tetap unknown', () => {
  assert.equal(commitFromEnv({ ASIKO_WEB_COMMIT: '98A2D2736950070F0734DA374B5CE740FE8DDD34' }), '98a2d27');
  assert.equal(commitFromEnv({ ASIKO_WEB_COMMIT: 'bukan-commit' }), null);
  const files: Record<string, string> = {
    '.git/HEAD': 'ref: refs/heads/main\n',
    '.git/refs/heads/main': '98a2d2736950070f0734da374b5ce740fe8ddd34\n',
  };
  assert.equal(commitFromGitDir(path => files[path] ?? null), '98a2d27');
  const packed: Record<string, string> = {
    '.git/HEAD': 'ref: refs/heads/main\n',
    '.git/packed-refs': '# pack-refs\n98a2d2736950070f0734da374b5ce740fe8ddd34 refs/heads/main\n',
  };
  assert.equal(commitFromGitDir(path => packed[path] ?? null), '98a2d27');
  assert.equal(commitFromGitDir(() => null), null);
});

test('Panel status dan Layar connector menampilkan Versi & pembaruan tanpa lipatan', () => {
  const pc = readFileSync('src/components/pc-status.tsx', 'utf8');
  const screen = readFileSync('src/components/remote-screen.tsx', 'utf8');
  const panel = readFileSync('src/components/version-info.tsx', 'utf8');
  assert.match(pc, /<VersionInfoPanel webVersion=\{status\?\.webVersion\}/);
  assert.doesNotMatch(pc, /Detail teknis versi/);
  assert.match(screen, /<VersionInfoPanel webVersion=\{webVersion\}/);
  assert.match(panel, /Versi &amp; pembaruan/);
  assert.doesNotMatch(panel, /<details/);
  const flowApi = readFileSync('src/app/api/flow/status/route.ts', 'utf8');
  const screenApi = readFileSync('src/app/api/screen/route.ts', 'utf8');
  assert.match(flowApi, /webVersion: webVersionInfo\(\)/);
  assert.match(screenApi, /webVersion, connectorBundle/);
});
