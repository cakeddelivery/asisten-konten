import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { seedWorkspaceRow } from './seed-workspace';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('auto mode: unverified scenes are re-QC-d automatically, never redrawn or escalated', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-auto-qc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: '7'.repeat(64) });
  const draftId = '11111111-1111-4111-8111-111111111111';
  const productId = '22222222-2222-4222-8222-222222222222';
  seedWorkspaceRow([], {
    profiles: [{ name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', id: 'diana', tiktokUsername: 'diana.livina' }],
    activeProfileId: 'diana',
    // No storyboardMode: default must be auto (system QC, no owner gate).
    productionProfiles: [{ accountId: 'browser:diana.livina', businessProfileId: 'diana', tiktokUsername: 'diana.livina',
      videosPerDay: 3, duration: '15', resolution: '720p', recommendedTimes: ['09:00'], enabled: true }],
    drafts: [{ id: draftId, profileId: 'diana', caption: 'Jas hujan gamis adem #fashion',
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      brief: { title: 'Jas Hujan Gamis', persona: 'AFFILIATOR', goal: 'Jualan', audience: 'Muslimah', tone: 'Semangat',
        duration: '10', restrictions: '-', cadence: 'Harian', cta: 'Keranjang kuning' },
      product: { id: productId, persona: 'AFFILIATOR', category: 'Fashion', name: 'Jas Hujan Gamis',
        knowledge: 'PVC tebal', target: '', shopId: '', weight: 10, profileId: 'diana' } }],
  });
  const { addMedia } = await import('../src/lib/media');
  assert.ok('id' in addMedia('admin', { kind: 'product', profile: 'diana', target: productId, image: png }));
  const store = await import('../src/lib/storyboard-store');
  assert.equal(store.storyboardModeForDraft(draftId), 'auto');
  store.ensureStoryboard(draftId);

  // No Gemini -> unverified. The system re-QCs the SAME still
  // automatically: no redraw, no budget spent, no owner decision asked.
  for (let i = 0; i < 6; i++) {
    const claimed = store.claimStoryboardScene('VM-TEST');
    assert.ok(claimed, `scene ${i} claimable`);
    await store.finishStoryboardScene(claimed.id, png, claimed.leaseToken, { machine: 'VM-TEST' });
  }
  const scenes = store.storyboardScenes(draftId);
  assert.ok(scenes.every(s => s.state === 'ready' && s.qc === 'unverified' && s.attempts === 0 && s.qcAttempts === 0),
    JSON.stringify(scenes.map(s => [s.key, s.state, s.qc, s.attempts, s.qcAttempts])));
  assert.equal(store.claimStoryboardScene('VM-TEST'), undefined, 'unverified is not redrawn');
  const gate = store.storyboardGateForDraft(draftId);
  assert.equal(gate.ok, false, 'credits never spent blind');
  assert.match(gate.ok ? '' : gate.detail, /mencoba lagi otomatis/);
  assert.doesNotMatch(gate.ok ? '' : gate.detail, /perlu keputusan pemilik/);
  // Gemini back: the same still passes without a new Flow draw.
  for (const scene of scenes)
    assert.equal((await store.runStoryboardQc(scene.id, async () => '{"ok":true,"problems":[]}')).qc, 'pass');
  assert.equal(store.storyboardGateForDraft(draftId).ok, true);
});

test('auto mode UI: approve is not a mandatory gate, Tinjau optional', () => {
  const board = readFileSync(new URL('../src/components/storyboard.tsx', import.meta.url), 'utf8');
  assert.match(board, /QC storyboard oleh sistem/);
  assert.match(board, /Tinjau hanya opsional/);
  // Approve-all only unlocks after QC passes (owner_pending); while QC locks
  // the render it is disabled with the reason (audit UI 2026-12-19).
  assert.match(board, /storyboardApproveState\(state\.gate, state\.mode\)/);
  assert.match(board, /disabled=\{!!busy \|\| approve\.disabled\}/);
  assert.match(board, /storyboard-approve-reason/);
});
