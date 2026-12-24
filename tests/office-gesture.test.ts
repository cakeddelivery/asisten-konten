import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  clampOfficeDistance, dragPolar, dragTurn, pinchDistance, wheelDistance,
} from '../src/lib/office-gesture';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

// Gestur virtual office (perintah Cak 2026-12-25): satu jari geser =
// orbit, cubit dua jari = pinch zoom, desktop drag mouse + roda zoom.
// Tombol putar/zoom di atas canvas dihilangkan.
test('pinch: cubit keluar memperbesar (jarak kamera mengecil), clamp 9..80', () => {
  assert.equal(pinchDistance(100, 200, 40), 20);
  assert.equal(pinchDistance(200, 100, 40), 80);
  assert.equal(pinchDistance(100, 1000, 40), 9, 'clamp dekat');
  assert.equal(pinchDistance(1000, 100, 40), 80, 'clamp jauh');
  assert.equal(pinchDistance(0, 100, 40), 40, 'jarak awal 0 tidak mengubah');
  assert.equal(clampOfficeDistance(1), 9);
  assert.equal(clampOfficeDistance(500), 80);
});

test('drag: delta piksel jadi sudut orbit, lonjakan besar di-clamp', () => {
  assert.ok(Math.abs(dragTurn(50) - 0.25) < 1e-9);
  assert.ok(Math.abs(dragTurn(-50) + 0.25) < 1e-9);
  assert.equal(dragTurn(100), 0.35, 'drag cepat tetap di-clamp per event');
  assert.equal(dragTurn(100_000), 0.35, 'satu event tidak memutar liar');
  assert.equal(dragTurn(-100_000), -0.35);
  assert.equal(dragPolar(1.15, 10_000), 1.2, 'polar clamp bawah');
  assert.equal(dragPolar(0.4, -10_000), 0.35, 'polar clamp atas');
  assert.ok(Math.abs(dragPolar(0.92, 10_000) - 1.12) < 1e-9, 'per event polar juga di-clamp');
});

test('roda mouse: zoom halus dan clamp', () => {
  assert.ok(wheelDistance(40, 100) > 40, 'roda ke bawah menjauh');
  assert.ok(wheelDistance(40, -100) < 40, 'roda ke atas mendekat');
  assert.equal(wheelDistance(80, 10_000), 80);
  assert.equal(wheelDistance(9, -10_000), 9);
});

test('virtual office: tombol kamera hilang, petunjuk gestur tampil, touch-action hanya di canvas', () => {
  const component = read('src/components/virtual-office.tsx');
  assert.doesNotMatch(component, /office-tools/, 'tombol putar/zoom di atas canvas dihilangkan');
  assert.match(component, /office-gesture-hint/, 'petunjuk gestur singkat');
  assert.match(component, /Geser untuk memutar/, 'petunjuk sentuh');
  assert.match(component, /cubit untuk zoom/i, 'petunjuk pinch');
  const css = read('src/app/globals.css');
  assert.match(css, /\.office-canvas\{touch-action:none/, 'gestur canvas tidak tabrakan scroll halaman');
  const scene = read('src/components/office-scene.ts');
  assert.match(scene, /pointermove/, 'drag/pinch lewat pointer events');
  assert.match(scene, /wheel/, 'desktop roda mouse zoom');
});

test('tombol status header: target sentuh >=44px dan label terbaca', () => {
  const css = read('src/app/globals.css');
  assert.match(css, /\.status-chip\{[^}]*min-height:44px/, 'chip status minimal 44px');
  const component = read('src/components/pc-status.tsx');
  assert.match(component, /aria-label=\{`Status produksi:/, 'aria-label status produksi');
  assert.match(component, /status-chip-label/, 'label teks kecil terbaca, bukan ikon saja');
});
