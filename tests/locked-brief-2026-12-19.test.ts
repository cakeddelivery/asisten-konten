import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildScenes, maxClipsPerVideo, thumbnailSeconds } from '../connector/flow-prompt.mjs';
import { productEnvironment, shortProductName } from '../connector/script-style.mjs';
import { lockedCoverText } from '../src/lib/cover-art';
import { defaultFlowResolution, flowCreditEstimate, flowMaxClips } from '../src/lib/domain';
import { storyboardScenePlans } from '../src/lib/storyboard-scenes';
import { SUBTITLE_MARGIN_RIGHT, SUBTITLE_MARGIN_TOP, SUBTITLE_STYLE, videoSubtitles } from '../src/lib/video-subtitles';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const briefFor = (name: string, knowledge = '') => ({
  title: name, goal: 'Jual', audience: 'Umum', tone: 'Santai', persona: 'AFFILIATOR',
  restrictions: 'Tanpa harga', cta: 'Keranjang kuning', duration: '10',
  seed: 'diana|2026-12-19T09:00:00.000Z|draft',
  product: { name, knowledge }, productReference: 'prod.jpg',
  backgroundReference: 'bg.jpg', firstFrameReference: 'ff.jpg',
});

test('brief terkunci: 10 detik = 5 scene terpisah, generate 4 detik, final 2 detik, default 360p 20 kredit', () => {
  const plan = buildScenes(briefFor("JAS HUJAN GAMIS SYAR'I Wanita PVC", 'jas hujan gamis tudung'), {});
  assert.equal(plan.lockedBrief, true);
  assert.equal(plan.clips, 5);
  assert.equal(maxClipsPerVideo, 5);
  assert.equal(flowMaxClips, 5);
  assert.deepEqual(plan.scenes.map(scene => scene.part), ['hook', 'tryIt', 'proofBeat', 'detail', 'cta']);
  assert.ok(plan.scenes.every(scene => scene.duration === 4 && scene.finalDuration === 2));
  assert.ok(plan.scenes.every(scene => scene.resolution === '360p'));
  assert.equal(plan.estimatedCredits, 20);
  assert.equal(flowCreditEstimate('10', '360p'), 20);
  assert.equal(flowCreditEstimate('10', '720p'), 60);
  assert.equal(flowCreditEstimate('8', '360p'), 20);
  assert.equal(defaultFlowResolution, '360p');
  assert.equal(thumbnailSeconds, 0.1);
  assert.equal(plan.thumbnailSeconds, 0.1);
  assert.deepEqual(plan.storyboard?.map(row => [row.start, row.end]),
    [[0, 2], [2, 4], [4, 6], [6, 8], [8, 10]]);
});

test('background konsisten adaptif: jas hujan outdoor hanya try-on/close-up, hook/detail/CTA background aktif', () => {
  const plan = buildScenes(briefFor("Jas Hujan Gamis Syar'i", 'jas hujan'), {});
  assert.deepEqual(plan.scenes.map(scene => scene.backgroundMode),
    ['active-background', 'outdoor', 'outdoor', 'active-background', 'active-background']);
  // Referensi background indoor tidak dikirim ke scene outdoor;
  // first-frame storyboard hanya scene hook.
  assert.ok(plan.scenes[0].reference_images?.includes('ff.jpg'));
  assert.ok(plan.scenes[0].reference_images?.includes('bg.jpg'));
  for (const scene of plan.scenes.slice(1)) assert.ok(!scene.reference_images?.includes('bg.jpg') || scene.backgroundMode === 'active-background');
  assert.ok(!plan.scenes[1].reference_images?.includes('bg.jpg'));
  assert.ok(!plan.scenes[2].reference_images?.includes('bg.jpg'));
  assert.ok(!plan.scenes[1].reference_images?.includes('ff.jpg'));
  assert.match(plan.scenes[1].prompt, /heavy rain/);
  assert.match(plan.scenes[0].prompt, /active ASIKO background/);
  assert.match(plan.scenes[3].prompt, /active ASIKO background/);
});

test('sepatu running try-on di jalan/track; mukena indoor semua scene background aktif', () => {
  const shoes = buildScenes(briefFor('Sepatu Running Pria Ringan', 'sepatu running'), {});
  assert.equal(shoes.environment?.outdoor, true);
  assert.match(shoes.scenes[1].prompt, /walking path or running track/);
  const mukena = buildScenes(briefFor('Mukena Safwah Rayon Premium', 'mukena rayon adem'), {});
  assert.equal(mukena.environment?.mode, 'indoor');
  assert.ok(mukena.scenes.every(scene => scene.backgroundMode === 'active-background'));
  assert.ok(mukena.scenes.every(scene => scene.reference_images?.includes('bg.jpg')));
  assert.equal(productEnvironment({ name: 'Gamis Rayon' }).outdoor, false);
});

test('VO hook menyebut nama produk, tiap line muat scene final, tanpa harga', () => {
  const plan = buildScenes(briefFor("JAS HUJAN GAMIS SYAR'I Wanita Menggunakan Bahan PVC", 'jas hujan'), {});
  assert.match(plan.hookLine, /Jas Hujan Syar'i ini!/);
  assert.equal(shortProductName('Mukena Safwah Rayon Premium'), 'Mukena Safwah Rayon');
  for (const row of plan.storyboard ?? []) {
    assert.ok(row.line.split(/\s+/).length <= 4, row.line);
    assert.doesNotMatch(row.line, /rp|harga|diskon|%/i);
  }
  assert.deepEqual(plan.speech?.map(lines => lines[0]?.text), plan.storyboard?.map(row => row.line));
});

test('thumbnail krem arch: teks nama produk responsif, tanpa harga', () => {
  assert.deepEqual(lockedCoverText('Mukena Safwah Rayon Premium'),
    { big: ['MUKENA', 'SAFWAH'], pill: 'RAYON PREMIUM', hook: 'SELEMBUT INI?!', fontSize: 118 });
  const rain = lockedCoverText("JAS HUJAN GAMIS SYAR'I Wanita Menggunakan Bahan PVC Tebal");
  assert.deepEqual(rain.big, ['JAS', 'HUJAN']);
  assert.equal(rain.pill, "GAMIS SYAR'I");
  assert.equal(rain.hook, 'SEKEREN INI?!');
  const long = lockedCoverText('Sepatu Running Ultraboost Lightweight Breathable');
  assert.ok(long.fontSize < rain.fontSize || long.big.join('').length >= rain.big.join('').length);
});

test('subtitle terkunci: pill kiri-atas kuning italic, aman keranjang kuning, offset thumbnail 0,1 detik', () => {
  assert.match(SUBTITLE_STYLE, /Poppins SemiBold,46,&H001FD2FF/);
  assert.match(SUBTITLE_STYLE, /,-1,-1,0,0,100,100,0,0,3,5,0,7,36,190,170,1$/);
  assert.equal(SUBTITLE_MARGIN_TOP, 170);
  assert.equal(SUBTITLE_MARGIN_RIGHT, 190);
  const ass = videoSubtitles([{ duration: 2, speech: [{ start: 0, end: 1.8, text: 'Jas Hujan ini!' }] }], 0.1);
  assert.match(ass, /Dialogue: 0,0:00:00\.10,/);
});

test('storyboard stills selaras 5 scene + background aktif/adaptif + thumbnail krem arch', () => {
  const plan = buildScenes(briefFor("Jas Hujan Gamis Syar'i", 'jas hujan'), {});
  const scenes = storyboardScenePlans({
    seed: 'diana|jas', productName: "Jas Hujan Gamis Syar'i", knowledge: 'jas hujan',
    backgroundLook: 'Kamar Pribadi walk-in closet beige', rows: plan.storyboard ?? [],
  });
  assert.deepEqual(scenes.map(scene => scene.key), ['hook', 'tryon', 'model', 'detail', 'cta', 'thumbnail']);
  assert.match(scenes[0].visual, /Kamar Pribadi/);
  assert.match(scenes[1].visual, /hujan deras/i);
  assert.match(scenes[2].visual, /hujan/i);
  assert.match(scenes[3].visual, /Kamar Pribadi/);
  assert.match(scenes[5].visual, /krem arch/i);
  assert.ok(scenes.slice(0, 5).every(scene => scene.line.length > 0));
});

test('default 360p + subtitle aktif + cover final tersimpan di jalur deliver/post-cover', () => {
  assert.match(read('connector/flow-prompt.mjs'), /options\.resolution === '720p' \? '720p' : '360p'/);
  assert.match(read('connector/flow-renderer.mjs'), /job\.resolution === "720p" \? "720p" : "360p"/);
  assert.match(read('src/lib/connector-deliver.ts'), /subtitles !== false/);
  assert.match(read('src/lib/connector-deliver.ts'), /renderLockedCover/);
  assert.match(read('src/lib/connector-deliver.ts'), /extractVideoFrame\(clipBlobs\[1\]/);
  assert.match(read('src/lib/tiktok-direct-queue.ts'), /coverSource:'locked-brief'/);
  assert.match(read('src/app/api/connector/post-cover/route.ts'), /browserPostCover/);
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
});
