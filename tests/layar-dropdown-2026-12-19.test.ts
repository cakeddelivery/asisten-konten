import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { chooseScreenMachine, screenDropdownMachines } from '../src/components/remote-screen';
import { machineRetired } from '../src/components/pc-status';

// Screenshot Cak 2026-12-19 22.37 WIB (/dashboard/layar): dropdown masih
// 4 opsi — VM-18-187-ubuntu + DESKTOP-TU2JAL8 (berlayar, segar) plus
// `default` dan VM-14-243-ubuntu (tanpa layar). Aturan terkunci: dropdown
// Layar connector hanya Desktop + VPS; mesin lama/tanpa layar dilipat di
// panel "Mesin lama".
const now = Date.now();
const vps = { machine: 'VM-18-187-ubuntu', busy: false, screen: true, fresh: true, reportedAt: now };
const desktop = { machine: 'DESKTOP-TU2JAL8', busy: true, screen: true, fresh: true, reportedAt: now };
const legacyDefault = { machine: 'default', busy: false, screen: false, fresh: false, reportedAt: now - 30 * 86_400_000 };
const legacyVm = { machine: 'VM-14-243-ubuntu', busy: false, screen: false, fresh: false, reportedAt: now - 30 * 86_400_000 };
const all = [vps, desktop, legacyDefault, legacyVm];

test('dropdown Layar: tepat Desktop + VPS, mesin tanpa layar tidak muncul', () => {
  assert.deepEqual(
    screenDropdownMachines(all).map(item => item.machine),
    ['VM-18-187-ubuntu', 'DESKTOP-TU2JAL8'],
  );
  // screen tidak diketahui (connector lama) juga bukan opsi dropdown.
  assert.deepEqual(
    screenDropdownMachines([{ machine: 'misterius', busy: false }]),
    [],
  );
  // Mesin berlayar tapi basi tetap tampil (disabled + label basi di UI),
  // hanya baris tanpa layar yang disembunyikan.
  const staleScreen = { machine: 'VM-9', busy: false, screen: true, fresh: false, reportedAt: now - 600_000 };
  assert.deepEqual(
    screenDropdownMachines([staleScreen, legacyDefault]).map(item => item.machine),
    ['VM-9'],
  );
});

test('mesin terpilih/default layar tidak pernah menunjuk mesin tanpa layar', () => {
  // Tanpa nama mesin: yang bekerja (Desktop) yang dibuka, bukan legacy.
  assert.equal(chooseScreenMachine(all).machine, 'DESKTOP-TU2JAL8');
  // Hanya satu mesin berlayar + legacy: mesin berlayar itu yang dibuka.
  assert.equal(chooseScreenMachine([legacyDefault, vps, legacyVm]).machine, 'VM-18-187-ubuntu');
  // Hanya mesin tanpa layar: tidak ada yang dibuka, ada peringatan.
  const none = chooseScreenMachine([legacyDefault, legacyVm]);
  assert.equal(none.machine, '');
  assert.match(none.warning, /fitur layar/);
  // Link menyebut mesin tanpa layar: tidak dibuka, tidak dialihkan diam-diam.
  const named = chooseScreenMachine(all, 'VM-14-243-ubuntu');
  assert.equal(named.machine, '');
  assert.match(named.warning, /tidak punya fitur layar/);
});

test('mesin tanpa layar tetap di panel Mesin lama terlipat, bukan hilang', () => {
  assert.equal(machineRetired(legacyDefault, now), true);
  assert.equal(machineRetired(legacyVm, now), true);
  assert.equal(machineRetired(vps, now), false);
  assert.equal(machineRetired(desktop, now), false);
  // Panelnya masih ada dan terlipat (<details>) di pc-status, dan dropdown
  // di remote-screen memetakan daftar berlayar saja.
  const pcStatus = readFileSync(new URL('../src/components/pc-status.tsx', import.meta.url), 'utf8');
  assert.match(pcStatus, /<details className="pc-more"><summary>Mesin lama \(/);
  assert.match(pcStatus, /filter\(item => machineRetired\(item\)\)/);
  const screen = readFileSync(new URL('../src/components/remote-screen.tsx', import.meta.url), 'utf8');
  assert.match(screen, /\{dropdownMachines\.map\(item => <option/);
  assert.doesNotMatch(screen, /\{machines\.map\(item => <option/);
});
