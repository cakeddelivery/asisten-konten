import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  classifyStoryboardVerdict, parseStoryboardVerdict, qcFixHint, storyboardGate,
  storyboardQcPrompt, storyboardScenePlans, SCENE_ORDER, SCENE_SHOTS,
} from '../src/lib/storyboard-scenes';
import { seedWorkspaceRow } from './seed-workspace';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// 2026-12-24: produksi Diana berhenti 4 hari. Semua slot masa depan
// tertahan Scene Hook QC-fix budget habis, padahal VPS/Flow/TikTok siap.
// Akar: shot Hook menuntut full-body (produk kecil) tetapi QC strict
// menolak produk terlalu kecil/detail tak terlihat sebagai "fix" —
// kontradiksi yang mustahil lulus lintas produk, lalu eskalasi manual
// memblokir semua slot berikutnya.

test('qc-hook: produk terlalu kecil = unverified, bukan produk beda', () => {
  assert.equal(classifyStoryboardVerdict(parseStoryboardVerdict(
    '{"ok":false,"problems":["produk terlalu kecil untuk diverifikasi"]}')).qc, 'unverified');
  assert.equal(classifyStoryboardVerdict(parseStoryboardVerdict(
    '{"ok":false,"problems":["detail logo tidak terlihat"]}')).qc, 'unverified');
  // Beda yang terbukti tetap fix, tidak dilonggarkan.
  assert.deepEqual(classifyStoryboardVerdict(parseStoryboardVerdict(
    '{"ok":false,"problems":["warna beda","produk terlalu kecil untuk diverifikasi"]}')),
    { qc: 'fix', problems: ['warna beda'] });
  assert.equal(classifyStoryboardVerdict(parseStoryboardVerdict(
    '{"ok":false,"problems":["produk tidak ada"]}')).qc, 'fix');
});

test('qc-hook: framing Hook dan prompt QC tidak lagi kontradiksi', () => {
  assert.match(SCENE_SHOTS.hook, /medium waist-up/);
  assert.match(SCENE_SHOTS.hook, /never a distant full-body/);
  assert.match(SCENE_SHOTS.hook, /SPOKEN audio only/);
  const qc = storyboardQcPrompt({ productName: 'Mukena Safwah Rayon Premium', key: 'hook' });
  assert.match(qc, /not visible at this distance.*NOT a mismatch/);
  assert.match(qc, /ABSENCE of any written product name.*correct/);
  assert.match(qc, /produk terlalu kecil untuk diverifikasi/);
  const plans = storyboardScenePlans({ seed: 's', productName: 'Mukena Safwah Rayon Premium', rows: [] });
  const hook = plans.find(plan => plan.key === 'hook')!;
  assert.match(hook.prompt, /No captions, subtitles, labels, written product name/);
  assert.match(qcFixHint('produk terlalu kecil untuk diverifikasi', 'hook'), /camera much closer/);
  assert.match(qcFixHint('teks nama produk garbled', 'hook'), /NO text at all/);
});

test('qc-hook: gate eskalasi menyebut alasan QC spesifik', () => {
  const scenes = SCENE_ORDER.map(key => ({ key, state: 'ready', qc: 'pass' as const, owner: 'pending' as const, qcAttempts: 0 }));
  const gate = storyboardGate(scenes.map(s => s.key === 'hook'
    ? { ...s, qc: 'fix' as const, qcAttempts: 3, qcReason: 'warna mukena beda' } : s), 'auto');
  assert.equal(gate.ok, false);
  assert.match(gate.ok ? '' : gate.detail, /alasan QC terakhir: warna mukena beda/);
});

test('qc-hook: scene budget habis hidup lagi sekali, lalu budget normal berlaku', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-qc-hook-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: '7'.repeat(64) });
  const draftId = '11111111-1111-4111-8111-111111111111';
  const productId = '22222222-2222-4222-8222-222222222222';
  seedWorkspaceRow([], {
    profiles: [{ name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', id: 'diana', tiktokUsername: 'diana.livina' }],
    activeProfileId: 'diana',
    productionProfiles: [{ accountId: 'browser:diana.livina', businessProfileId: 'diana', tiktokUsername: 'diana.livina',
      videosPerDay: 3, duration: '10', resolution: '360p', recommendedTimes: ['09:00'], enabled: true }],
    drafts: [{ id: draftId, profileId: 'diana', tiktokAccountId: 'browser:diana.livina',
      caption: 'Mukena adem #fashion', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      brief: { title: 'Mukena Safwah Rayon Premium', persona: 'AFFILIATOR', goal: 'Jualan', audience: 'Wanita',
        tone: 'Semangat', duration: '10', restrictions: '-', cadence: 'Harian', cta: 'Keranjang kuning' },
      product: { id: productId, persona: 'AFFILIATOR', category: 'Fashion', name: 'Mukena Safwah Rayon Premium',
        knowledge: 'Rayon premium adem', target: '', shopId: '', weight: 60, profileId: 'diana' } }],
  });
  const { addMedia } = await import('../src/lib/media');
  assert.ok('id' in addMedia('admin', { kind: 'product', profile: 'diana', target: productId, image: png }));
  const store = await import('../src/lib/storyboard-store');
  store.ensureStoryboard(draftId);
  const hookOf = () => store.storyboardScenes(draftId).find(s => s.key === 'hook')!;

  // Keadaan live 24 Des: Hook ready QC-fix, budget 3 habis, tanpa revival.
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare(`UPDATE asiko_storyboard_scene SET state='ready', qc='fix', owner='pending',
    source='flow', qc_attempts=3, qc_reason='produk terlalu kecil untuk diverifikasi'
    WHERE draft_id=? AND scene_key='hook'`).run(draftId);
  db.close();

  // Sweep/gate menghidupkan lagi sekali dengan prompt korektif, tanpa
  // menyetujui produk beda foto.
  store.storyboardGateForDraft(draftId);
  let hook = hookOf();
  assert.equal(hook.state, 'queued', 'scene budget habis digambar ulang otomatis sesudah perbaikan kriteria');
  assert.equal(hook.qcAttempts, 0);
  assert.equal(hook.qcRevival, 'qc-hook-24des-v40');
  assert.equal(store.approveStoryboardScene(hook.id), false);
  const claimed = store.claimStoryboardScene('VM-TEST');
  assert.equal(claimed?.id, hook.id);
  assert.match(claimed!.prompt, /QC FIX REQUIRED/);
  assert.match(claimed!.prompt, /camera much closer/);
  assert.match(claimed!.prompt, /No captions, subtitles, labels, written product name/);
  await store.finishStoryboardScene(claimed!.id, png, claimed!.leaseToken, { machine: 'VM-TEST' });

  // Sesudah revival, budget normal 3x berlaku dan eskalasi kembali —
  // tidak ada loop revival tanpa batas.
  const fixAsk = async () => '{"ok":false,"problems":["warna mukena beda"]}';
  for (let round = 1; round <= 3; round++) {
    assert.equal((await store.runStoryboardQc(hookOf().id, fixAsk)).qc, 'fix');
    assert.equal(hookOf().state, 'queued', `round ${round} regenerate otomatis`);
    const next = store.claimStoryboardScene('VM-TEST');
    assert.equal(next?.id, hookOf().id);
    await store.finishStoryboardScene(next!.id, png, next!.leaseToken, { machine: 'VM-TEST' });
  }
  assert.equal((await store.runStoryboardQc(hookOf().id, fixAsk)).qc, 'fix');
  hook = hookOf();
  assert.equal(hook.state, 'ready');
  assert.equal(hook.qcAttempts, 3);
  const gate = store.storyboardGateForDraft(draftId);
  assert.match(gate.ok ? '' : gate.detail, /perlu keputusan pemilik/);
  assert.match(gate.ok ? '' : gate.detail, /warna mukena beda/);
  assert.equal(hookOf().state, 'ready', 'revival hanya sekali per perbaikan kriteria');
});

test('qc-hook: rilis connector dan brief naik bersama', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122402');
  assert.match(read('connector/brief-version.mjs'), /flow-ready-24des-v41/);
  assert.match(read('src/lib/connector-brief.ts'), /flow-ready-24des-v41/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122402/);
});
