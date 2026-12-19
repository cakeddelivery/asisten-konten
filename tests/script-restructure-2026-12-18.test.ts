import assert from 'node:assert/strict';
import test from 'node:test';
import { buildScenes } from '../connector/flow-prompt.mjs';
import { scriptStyle, SCRIPT_STYLES, SECTORS } from '../connector/script-style.mjs';
import { coverHook } from '../src/lib/cover-art';
import { cleanAiCaption } from '../src/lib/ai-copywriter';
import { storyboardScenePlans } from '../src/lib/storyboard-scenes';

const briefFor = (name: string, knowledge: string, seed: string) => ({
  title: name, goal: 'Jualan', audience: 'penonton TikTok pencari produk ini', tone: 'Santai',
  persona: 'AFFILIATOR', cta: 'Keranjang kuning', seed,
  product: { name, knowledge },
});
const words = (line: string) => line.trim().split(/\s+/).filter(Boolean).length;

test('10 detik brief terkunci = hook nama produk-try on-close-up bukti-detail-CTA, tanpa harga/sapaan', () => {
  const plan = buildScenes(briefFor('Jas Hujan Gamis Syari Wanita', 'panjang, tudung, PVC',
    'diana|2026-12-19T08:00:00.000Z|jas'), { duration: 10, voice: 'female' });
  assert.equal(plan.error, undefined);
  assert.deepEqual(plan.storyboard!.map(row => row.part),
    ['Hook — nama produk', 'Try on / coba produk', 'Close-up bukti relevan', 'Detail produk', 'CTA']);
  const lines = plan.storyboard!.map(row => row.line);
  assert.match(lines[0], /Jas Hujan Syari ini!/);
  assert.match(lines[1], /Tudungnya nutup hijab/);
  assert.match(lines[2], /Airnya langsung meluncur/);
  assert.ok(lines.reduce((n, line) => n + words(line), 0) <= 22, lines.join(' / '));
  assert.ok(words(lines[0]) <= 7);
  for (const line of lines) {
    assert.doesNotMatch(line, /\bharga\b|\brp\.?\s?\d|diskon|%/i, line);
    assert.doesNotMatch(line, /^(hai|halo)\s+\w+/i, line);
  }
  // Satu CTA saja di beat terakhir.
  assert.match(lines[4], /keranjang kuning|komen|checkout|MAU/i);
  assert.doesNotMatch(lines.slice(0, 4).join(' '), /keranjang kuning|komen|checkout/i);
  // Bukti relevan, bukan close-up logo/kain diam.
  const text = plan.scenes.map((s: any) => s.prompt).join(' ');
  assert.match(text, /water is poured on the sleeve and visibly runs off/);
  assert.match(text, /hood covers the hijab/);
  assert.match(text, /never a logo, still fabric, packaging or face alone/);
  assert.match(text, /NATURAL HUMAN STYLE/);
  assert.match(text, /no silent gap longer than 0\.3 seconds/);
  assert.equal(plan.scenes.reduce((n: number, s: any) => n + s.finalDuration, 0), 10);
  assert.equal(plan.scenes.reduce((n: number, s: any) => n + s.duration, 0), 20, 'generate 5x4 detik');
  // Tiap scene satu line yang muat di scene final 2 detik.
  assert.equal(plan.speech!.length, 5);
  for (const lines of plan.speech!) assert.ok(lines[0].end <= 2, JSON.stringify(lines));
});

test('setiap konten beda style: slot berurutan dan sektor berbeda', () => {
  const slots = [8, 13, 18, 23].map(hour => buildScenes(
    briefFor('Gamis Jasmine Dress Rayon', 'rayon adem',
      `diana|2026-12-19T${String(hour).padStart(2, '0')}:00:00.000Z|gamis`), { duration: 10 }).style!.id);
  assert.equal(new Set(slots).size, slots.length, slots.join(','));
  const sectors = [
    ['Gamis Jasmine', 'rayon', 'fashion'], ['Box Penyimpanan Lipat', 'tutup klik', 'rumah'],
    ['Lipstik Matte', 'ringan', 'kecantikan'], ['Keripik Singkong Pedas', 'renyah', 'makanan'],
    ['Vacuum Mini Portable', 'sedot remah', 'gadget'],
  ] as const;
  const ids = sectors.map(([name, knowledge, sector]) => {
    const plan = buildScenes(briefFor(name, knowledge, 'diana|2026-12-19T08:00:00.000Z|x'), { duration: 10 });
    assert.equal(plan.style!.sector, sector, name);
    assert.match(plan.scenes[0].prompt, new RegExp(`SCRIPT STYLE \\(${sector}/`));
    return plan.style!.id;
  });
  assert.equal(new Set(ids).size, ids.length, ids.join(','));
  for (const sector of SECTORS) assert.ok(SCRIPT_STYLES[sector].length >= 4, sector);
  // Draft yang sama selalu style yang sama (render ulang tidak ganti gaya).
  const a = scriptStyle({ kind: 'fashion', name: 'Gamis', seed: 'diana|2026-12-19T08:00:00.000Z|a' });
  const b = scriptStyle({ kind: 'fashion', name: 'Gamis', seed: 'diana|2026-12-19T08:00:00.000Z|a' });
  assert.equal(a.id, b.id);
});

test('8 detik brief terkunci 5 scene dan storyboard stills memakai bukti relevan', () => {
  const plan = buildScenes(briefFor('Jas Hujan Gamis Syari', 'panjang tudung',
    'diana|2026-12-19T08:00:00.000Z|jas'), { duration: 8 });
  assert.deepEqual(plan.storyboard!.map(row => row.part),
    ['Hook — nama produk', 'Try on / coba produk', 'Close-up bukti relevan', 'Detail produk', 'CTA']);
  assert.match(plan.storyboard![0].line, /Jas Hujan Syari ini!/);
  const scenes = storyboardScenePlans({ seed: 'diana|jas', productName: 'Jas Hujan Gamis Syari',
    rows: plan.storyboard!.map(row => ({ part: row.part, visual: row.visual, line: row.line })) });
  const detail = scenes.find(scene => scene.key === 'detail')!;
  assert.match(detail.visual, /active ASIKO background/);
  const model = scenes.find(scene => scene.key === 'model')!;
  assert.match(model.visual, /relevant proof close-up/);
  assert.match(model.visual, /never a logo, still fabric/);
});

test('caption kreator tanpa menyapa Diana dan cover hook tanpa harga tetap berlaku', () => {
  assert.equal(cleanAiCaption('Hai Diana, aku nemu jas hujan ini.'), 'Aku nemu jas hujan ini.');
  const hook = coverHook({ seed: 'jas|thumbnail', title: 'Jas Hujan Gamis Syari Wanita' });
  assert.doesNotMatch(hook, /\bharga\b|\brp\b|diskon/i, hook);
  assert.ok(words(hook) <= 7, hook);
});
