import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildScenes } from '../connector/flow-prompt.mjs';
import { overlayCoverHook } from '../src/lib/cover-art';
import {
  parseStoryboardVerdict, storyboardGate, storyboardQcPrompt, storyboardScenePlans, SCENE_ORDER,
} from '../src/lib/storyboard-scenes';
import { seedWorkspaceRow } from './seed-workspace';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const brief = { title: 'Gamis Malaysia Layer Elegan', goal: 'Jualan gamis', audience: 'Muslimah', tone: 'Semangat',
  persona: 'AFFILIATOR', restrictions: '', cta: 'Keranjang kuning',
  product: { name: 'Gamis Malaysia Layer Elegan', knowledge: 'Layer elegan, bahan adem', photo: true } };

test('storyboard plans cover the five-shot grammar plus a unique Flow thumbnail', () => {
  const plan = buildScenes(brief, { duration: 15, voice: 'female' });
  const input = { seed: 'diana|2026-12-18|draft-1', productName: brief.product.name,
    title: brief.title, caption: 'Gamis layer ini adem banget dipakai harian', goal: brief.goal, rows: plan.storyboard ?? [] };
  const scenes = storyboardScenePlans(input);
  assert.deepEqual(scenes.map(s => s.key), SCENE_ORDER);
  assert.deepEqual(scenes.slice(0, 5).map(s => s.part),
    ['Hook close-up produk', 'Model ngomong', 'Try on / coba produk', 'Detail produk', 'CTA']);
  for (const scene of scenes) {
    assert.match(scene.prompt, /real product photo as the exact reference/);
    assert.match(scene.prompt, /PRODUCT LOCK/);
    assert.match(scene.prompt, /dimensions and size relative to hand\/body/);
  }
  assert.match(scenes[0].prompt, /hook action already in progress/);
  assert.match(scenes[3].prompt, /relevant proof close-up/);
  const thumb = scenes[5];
  assert.ok(thumb.hook && thumb.hook.split(/\s+/).length <= 7);
  assert.match(thumb.prompt, /safe zone/);
  assert.match(thumb.prompt, /Do not draw the text yourself/);
  // Same product, next draft: different thumbnail composition/hook variation.
  const next = storyboardScenePlans({ ...input, seed: 'diana|2026-12-19|draft-2' });
  assert.notEqual(next[5].prompt, thumb.prompt);
  const regen = storyboardScenePlans({ ...input, variant: 1 });
  assert.notEqual(regen[5].prompt, thumb.prompt);
});

test('storyboard QC prompt is strict and an unclear verdict never passes', () => {
  const prompt = storyboardQcPrompt({ productName: 'Gamis', key: 'thumbnail', hook: 'Gamis adem banget!' });
  assert.match(prompt, /dimensions or size relative/);
  assert.match(prompt, /top safe zone/);
  assert.match(prompt, /generic long shot of the model talking/);
  assert.deepEqual(parseStoryboardVerdict('{"ok":true,"problems":[]}'), { ok: true, problems: [] });
  assert.equal(parseStoryboardVerdict('{"ok":false,"problems":["warna beda"]}').ok, false);
  assert.equal(parseStoryboardVerdict('tidak jelas').ok, false);
  assert.equal(parseStoryboardVerdict('{}').ok, false);
});

test('gate locks Flow video credits until QC pass / owner approval per mode', () => {
  const ready = SCENE_ORDER.map(key => ({ key, state: 'ready', qc: 'pass' as const, owner: 'pending' as const }));
  assert.equal(storyboardGate(ready, 'auto').ok, true);
  assert.equal(storyboardGate(ready, 'owner').ok, false, 'owner mode needs approval');
  assert.equal(storyboardGate(ready.map(s => ({ ...s, owner: 'approved' as const })), 'owner').ok, true);
  assert.equal(storyboardGate([], 'off').ok, true);
  const fix = ready.map(s => s.key === 'detail' ? { ...s, qc: 'fix' as const } : s);
  assert.equal(storyboardGate(fix, 'auto').ok, false);
  assert.equal(storyboardGate(fix.map(s => s.key === 'detail' ? { ...s, owner: 'approved' as const } : s), 'auto').ok, true,
    'owner may approve a QC-fix scene after seeing it');
  const unverified = ready.map(s => s.key === 'hook' ? { ...s, qc: 'unverified' as const } : s);
  assert.equal(storyboardGate(unverified, 'auto').ok, false, 'unverified never spends credits blind');
  const queued = ready.map(s => s.key === 'cta' ? { ...s, state: 'queued' } : s);
  assert.equal(storyboardGate(queued, 'auto').ok, false);
});

test('thumbnail hook overlay renders a 1080x1920 safe-zone cover', async () => {
  const out = await overlayCoverHook({ bytes: png, mime: 'image/png' }, { seed: 'thumb-1', hook: 'Gamis adem banget!' });
  assert.equal(out.mime, 'image/jpeg');
  assert.ok(out.bytes.length > 1000);
  assert.ok(out.design.textTop >= 170);
});

test('store: scenes queue, Flow finish + QC state, approve unlocks, regenerate requeues, fallback provenance', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-storyboard-'));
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
      videosPerDay: 3, duration: '15', resolution: '720p', recommendedTimes: ['09:00'], enabled: true, storyboardMode: 'owner' }],
    drafts: [{ id: draftId, profileId: 'diana', caption: 'Gamis layer ini adem banget dipakai harian #fashion',
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      brief: { title: brief.title, persona: 'AFFILIATOR', goal: brief.goal, audience: brief.audience, tone: brief.tone,
        duration: '15', restrictions: '-', cadence: 'Harian', cta: 'Keranjang kuning' },
      product: { id: productId, persona: 'AFFILIATOR', category: 'Fashion', name: brief.product.name,
        knowledge: brief.product.knowledge, target: '', shopId: '', weight: 10, profileId: 'diana' } }],
  });
  const { addMedia } = await import('../src/lib/media');
  assert.ok('id' in addMedia('admin', { kind: 'product', profile: 'diana', target: productId, image: png }));
  const store = await import('../src/lib/storyboard-store');

  assert.equal(store.storyboardApplies(draftId), true);
  assert.equal(store.storyboardModeForDraft(draftId), 'owner');
  const scenes = store.ensureStoryboard(draftId);
  assert.equal(scenes.length, 6);
  assert.equal(store.storyboardGateForDraft(draftId).ok, false, 'locked before stills exist');

  // Connector draws every scene in Flow; QC is unverified without Gemini.
  for (let i = 0; i < 6; i++) {
    const claimed = store.claimStoryboardScene('DESKTOP-TEST');
    assert.ok(claimed, `scene ${i} claimable`);
    assert.match(claimed.prompt, /PRODUCT LOCK/);
    const finished = await store.finishStoryboardScene(claimed.id, png, claimed.leaseToken,
      { machine: 'DESKTOP-TEST', release: 2026121702, briefVersion: 'storyboard-thumbnail-qc-v3' });
    assert.ok('id' in finished);
  }
  const ready = store.storyboardScenes(draftId);
  assert.ok(ready.every(s => s.state === 'ready' && s.source === 'flow' && s.hasImage));
  assert.ok(ready.every(s => s.qc === 'unverified'), 'no Gemini: unverified, never silent pass');
  assert.equal(store.storyboardGateForDraft(draftId).ok, false, 'owner mode + unverified stays locked');
  assert.equal(store.storyboardThumbnail(draftId), undefined, 'unverified thumbnail not used as cover yet');

  for (const scene of ready) assert.equal(store.approveStoryboardScene(scene.id), true);
  assert.equal(store.storyboardGateForDraft(draftId).ok, true, 'owner approval unlocks');
  const thumb = store.storyboardThumbnail(draftId);
  assert.equal(thumb?.source, 'flow');
  assert.equal(thumb?.machine, 'DESKTOP-TEST');

  // Regenerate one scene: variant bumps, gate locks again, Flow failure falls
  // back to the server composite with honest provenance.
  const detail = ready.find(s => s.key === 'detail')!;
  assert.equal(store.regenerateStoryboardScene(detail.id), true);
  assert.equal(store.storyboardGateForDraft(draftId).ok, false);
  // Flow failure retries automatically (bounded, new variant) before any
  // fallback or owner decision; only the 3rd failure falls back.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const reclaimed = store.claimStoryboardScene('VM-TEST');
    assert.equal(reclaimed?.id, detail.id);
    const failed = await store.failStoryboardScene(detail.id, 'flow_render_failed', reclaimed!.leaseToken);
    const scene = store.storyboardScenes(draftId).find(s => s.key === 'detail')!;
    if (attempt < 3) {
      assert.ok('retry' in failed && failed.retry, `attempt ${attempt} requeues in Flow`);
      assert.equal(scene.state, 'queued');
      assert.equal(scene.attempts, attempt);
      assert.match(scene.error ?? '', /flow:flow_render_failed/);
    } else {
      assert.ok('fallback' in failed && failed.fallback);
      assert.equal(scene.state, 'ready');
      assert.equal(scene.source, 'server-fallback');
      assert.equal(scene.qc, 'fix', 'same-photo fallback never claims QC pass for this shot');
      assert.match(scene.qcReason ?? '', /bukan shot Detail produk/);
      assert.match(scene.error ?? '', /flow:flow_render_failed/);
    }
  }
});

test('storyboard/QC adopt affiliate craft: varied shots, anti-glitch physics, safe thumbnail', () => {
  const plans = storyboardScenePlans({ seed: 'diana|draft-x', productName: 'Gamis X', rows: [] });
  const all = plans.map(plan => plan.prompt).join('\n');
  assert.match(all, /one video, one product, one message/);
  assert.match(all, /wider process\/use shot/);
  assert.match(all, /honest reaction/);
  assert.match(all, /relevant proof close-up/);
  assert.match(all, /never floating, spinning on its own, appearing\/disappearing or switching hands/);
  assert.match(all, /no text covering the face or chest-to-head/);
  assert.match(all, /never a black or blank frame/);
  const qc = storyboardQcPrompt({ productName: 'Gamis X', key: 'thumbnail' });
  assert.match(qc, /spinning on its own, appearing\/disappearing, switching hands/);
  assert.match(qc, /black or blank still/);
  assert.match(qc, /top safe zone/);
});

test('storyboard Setujui + Regenerate scene stay one row without overflow', () => {
  const css = readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.storyboard-actions\{[^}]*flex-wrap:nowrap/);
  assert.match(css, /\.storyboard-actions \.btn\{[^}]*flex:1 1 0;min-width:0;white-space:nowrap/);
});
