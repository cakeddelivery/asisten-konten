import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { machineVersionRow, windowsUpdateCommand } from '../src/lib/version-info';

// Cak 2026-12-19 10.15 WIB: "kok sekarang tidak ada salin perintah update
// connector PC ya" — Desktop stuck on 2026121702, the version panel only
// said "unduh pemasang connector" with nothing to copy or run.

const bundle = { release: 2026121902, hash: 'f0f004f92e4c5787', briefVersion: 'auto-retry-posting-v24' };
const now = Date.parse('2026-12-19T03:15:00.000Z'); // 10.15 WIB

test('Desktop belum naik: tombol salin perintah update wajib tampil, alasan menunjuk tombolnya', () => {
  const row = machineVersionRow({
    machine: 'DESKTOP-TU2JAL8', fresh: true, reportedAt: now,
    release: 2026121702, briefVersion: 'storyboard-thumbnail-qc-v3',
  }, bundle, now);
  assert.equal(row.isDesktop, true);
  assert.equal(row.needsPcUpdate, true);
  assert.match(row.reason, /salin perintah update connector PC di bawah ini sekali untuk naik ke rilis 2026121902 dan memasang supervisor/);
  assert.match(row.reason, /bootstrap|memasang supervisor; sesudah itu PC naik sendiri/);
  assert.doesNotMatch(row.reason, /unduh pemasang/);
});

test('Desktop versi terbaru tidak ditawari perintah; VPS tidak pernah', () => {
  const desktop = machineVersionRow({
    machine: 'DESKTOP-TU2JAL8', fresh: true, reportedAt: now, release: 2026121902,
  }, bundle, now);
  assert.equal(desktop.state, 'latest');
  assert.equal(desktop.needsPcUpdate, false);
  const vps = machineVersionRow({
    machine: 'VM-18-187-ubuntu', fresh: true, reportedAt: now, release: 2026121813,
  }, bundle, now);
  assert.equal(vps.isDesktop, false);
  assert.equal(vps.needsPcUpdate, false);
  // Versi Desktop belum terbaca juga dapat perintahnya (bukan jalan buntu).
  const unknown = machineVersionRow({ machine: 'DESKTOP-TU2JAL8', fresh: true, reportedAt: now }, bundle, now);
  assert.equal(unknown.needsPcUpdate, true);
  assert.match(unknown.reason, /salin perintah update connector PC/);
});

test('Perintah PowerShell aman: tanpa secret, kunci dibaca dari worker.json PC itu', () => {
  const command = windowsUpdateCommand();
  // No credential value, placeholder, or token-shaped string in the text
  // that lands on the clipboard.
  assert.doesNotMatch(command, /asikoc_[A-Za-z0-9]/);
  assert.doesNotMatch(command, /<token>|Bearer [A-Za-z0-9_-]{8,}|owner:[A-Za-z0-9]/);
  assert.match(command, /Join-Path \$data 'worker\.json'/);
  assert.match(command, /\$w\.askoPassword/);
  assert.match(command, /\$w\.token -like 'asikoc_\*'/);
  // Never prints the secret it read.
  assert.doesNotMatch(command, /Write-Host[^\n]*\$(secret|auth|w\.)/);
  // Downloads only from the server already configured on that PC.
  assert.match(command, /\$w\.server\.TrimEnd\('\/'\) \+ '\/api\/connector\/bundle'/);
});

test('Perintah PowerShell: berhenti saat sibuk, anti-downgrade, backup, data utuh, verifikasi health', () => {
  const command = windowsUpdateCommand();
  assert.match(command, /127\.0\.0\.1:8787\/worker/);
  assert.match(command, /sedang merender\/memposting\. Tunggu sampai selesai/);
  assert.match(command, /if \(\$new -lt \$cur\)/);
  assert.match(command, /anti-downgrade/);
  assert.match(command, /\$prev = \$app \+ '\.prev'/);
  assert.match(command, /Move-Item \$app \$prev/);
  // Data folder (Chrome profiles + worker.json) is never removed/moved.
  assert.doesNotMatch(command, /(Remove-Item|Move-Item)[^\n]*\$data/);
  // Startup shortcut + protocol point at the new app, so the old folder
  // cannot come back at next sign-in.
  assert.match(command, /AsKO Connector\.lnk/);
  assert.match(command, /HKCU:\\Software\\Classes\\asiko-connector/);
  // Success is claimed only after /health answers, with the panel hint.
  assert.match(command, /127\.0\.0\.1:8787\/health/);
  assert.match(command, /Selesai: connector rilis \$\(\$h\.release\) menyala/);
  assert.match(command, /panel Versi & pembaruan di dashboard: Desktop harus badge Versi terbaru/);
});

test('Panel Versi & pembaruan menampilkan tombol salin + hint di baris Desktop', () => {
  const panel = readFileSync('src/components/version-info.tsx', 'utf8');
  assert.match(panel, /Salin perintah update connector PC/);
  assert.match(panel, /row\.needsPcUpdate && <PcUpdateCommand row=\{row\}\/>/);
  assert.match(panel, /navigator\.clipboard\.writeText\(command\)/);
  assert.match(panel, /Perintah tersalin/);
  assert.match(panel, /Hint berhasil: PowerShell menulis/);
  assert.match(panel, /badge <b>Versi terbaru<\/b>/);
  assert.match(panel, /perintah ini tidak berisi kunci/i);
  // Same panel on Layar connector, so the button is there too.
  const screen = readFileSync('src/components/remote-screen.tsx', 'utf8');
  assert.match(screen, /<VersionInfoPanel webVersion=\{webVersion\}/);
  const pc = readFileSync('src/components/pc-status.tsx', 'utf8');
  assert.match(pc, /salin perintah update connector PC di panel Versi & pembaruan/);
  assert.doesNotMatch(pc, /unduh pemasang connector untuk memperbarui/);
});
