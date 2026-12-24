import assert from 'node:assert/strict';
import test from 'node:test';
import {
  azkaLaneMode, azkaSceneRequest, azkaSpeechLine, nextAzkaDuration,
} from '../src/lib/render-lanes/azka';

test('flag lane azka default mati, on hanya nilai eksplisit', () => {
  assert.equal(azkaLaneMode({}), 'off');
  assert.equal(azkaLaneMode({ ASIKO_AZKA_LANE: 'off' }), 'off');
  assert.equal(azkaLaneMode({ ASIKO_AZKA_LANE: 'on' }), 'on');
  assert.equal(azkaLaneMode({ ASIKO_AZKA_LANE: 'internal' }), 'internal');
  assert.equal(azkaLaneMode({ ASIKO_AZKA_LANE: 'ngawur' }), 'off');
});

test('durasi scene azka minimum 5 detik dari pilihan resmi', () => {
  assert.equal(nextAzkaDuration(2), 5);
  assert.equal(nextAzkaDuration(5), 5);
  assert.equal(nextAzkaDuration(6), 8);
  assert.equal(nextAzkaDuration(15), 15);
  assert.equal(nextAzkaDuration(20), 15);
});

test('request scene r2v 720p membawa peran referensi dan dialog lipsync', () => {
  const req = azkaSceneRequest({
    prompt: 'Scene hook mukena',
    line: 'Mukena rayon Safwah selembut ini, lho!',
    references: [
      { role: 'model', dataUrl: 'data:image/jpeg;base64,AAA' },
      { role: 'product', dataUrl: 'data:image/jpeg;base64,BBB' },
      { role: 'background', dataUrl: 'data:image/jpeg;base64,CCC' },
    ],
    finalSeconds: 2,
  });
  assert.equal(req.mode, 'r2v');
  assert.equal(req.ratio, '9:16');
  assert.equal(req.duration, 5);
  assert.equal(req.resolution, '720p');
  assert.deepEqual(req.references, [
    'data:image/jpeg;base64,AAA',
    'data:image/jpeg;base64,BBB',
    'data:image/jpeg;base64,CCC',
  ]);
  assert.match(req.prompt, /image 1 is the MODEL/);
  assert.match(req.prompt, /image 2 is the PRODUCT/);
  assert.match(req.prompt, /image 3 is the BACKGROUND/);
  assert.match(req.prompt, /Mukena rayon Safwah selembut ini, lho!/);
  assert.match(req.prompt, /lip-sync/i);
  assert.match(req.prompt, /first 2 seconds/);
});

test('scene detail tetap punya baris suara, tidak bisu', () => {
  assert.equal(azkaSpeechLine('detail', ''), 'Lihat detailnya, rapi banget.');
  assert.equal(azkaSpeechLine('cta', ''), 'Cek keranjang kuning ya.');
  assert.equal(azkaSpeechLine('hook', '  Halo kak  '), 'Halo kak');
});

import { AzkaClient, AzkaError } from '../src/lib/render-lanes/azka';
import { azkaDailySceneCap } from '../src/lib/render-lanes/azka-worker';

test('klien azka mengirim header normal dan Bearer, error jadi AzkaError', async () => {
  const seen: Record<string, string> = {};
  const fake = async (_url: string, init: RequestInit) => {
    Object.assign(seen, init.headers as Record<string, string>);
    return new Response(JSON.stringify({ error: 'kuota habis' }), { status: 429 });
  };
  const client = new AzkaClient('kunci-tes', fake as typeof fetch);
  await assert.rejects(client.status(), (error: unknown) =>
    error instanceof AzkaError && error.status === 429 && error.code === 'kuota habis');
  assert.equal(seen.Authorization, 'Bearer kunci-tes');
  assert.match(seen['User-Agent'], /ASIKO/);
  assert.equal(seen.Accept, 'application/json');
});

test('rem biaya harian scene azka dari env', () => {
  assert.equal(azkaDailySceneCap({}), 300);
  assert.equal(azkaDailySceneCap({ ASIKO_AZKA_DAILY_SCENES: '50' }), 50);
  assert.equal(azkaDailySceneCap({ ASIKO_AZKA_DAILY_SCENES: 'abc' }), 300);
});

import { azkaClipPlan } from '../src/lib/render-lanes/azka';
import { parseGroqScript } from '../src/lib/render-lanes/groq';

test('kombinasi clip azka minimal 15 detik menyesuaikan kompleksitas', () => {
  assert.deepEqual(azkaClipPlan(0), [5, 5, 5]);
  assert.deepEqual(azkaClipPlan(2), [5, 5, 5, 5]);
  assert.deepEqual(azkaClipPlan(5), [8, 8, 5]);
  for (const score of [0, 1, 2, 3, 9]) {
    assert.ok(azkaClipPlan(score).reduce((a, b) => a + b, 0) >= 15);
  }
});

test('skrip Groq divalidasi: nama produk wajib, CTA keranjang kuning, tanpa harga hook', () => {
  const ok = parseGroqScript(JSON.stringify({
    hook: 'Mukena Safwah adem banget', lines: ['Mukena Safwah adem banget', 'Bahannya lembut', 'Cek keranjang kuning sekarang'],
    visual: ['a', 'b', 'c'], caption: 'Mukena Safwah', hashtags: ['#mukena'],
  }), 'Mukena Safwah', 3);
  assert.equal(ok?.lines.length, 3);
  assert.equal(parseGroqScript('{"hook":"x"}', 'Mukena Safwah', 3), undefined);
  assert.equal(parseGroqScript(JSON.stringify({
    hook: 'Promo Rp50rb', lines: ['Mukena Safwah Rp50rb', 'b', 'cek keranjang kuning'],
    visual: ['a', 'b', 'c'], caption: 'x', hashtags: [],
  }), 'Mukena Safwah', 3), undefined);
});
