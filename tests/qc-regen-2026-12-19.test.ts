import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { classifyStoryboardVerdict, parseStoryboardVerdict, storyboardGate, SCENE_ORDER } from '../src/lib/storyboard-scenes';
import { seedWorkspaceRow } from './seed-workspace';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('qc-regen: verdict tidak jelas = unverified, bukan produk beda', () => {
  assert.deepEqual(classifyStoryboardVerdict(parseStoryboardVerdict('tidak jelas')),
    { qc: 'unverified', problems: ['QC tidak memberi verdict jelas'] });
  assert.equal(classifyStoryboardVerdict(parseStoryboardVerdict('{}')).qc, 'unverified');
  assert.equal(classifyStoryboardVerdict(parseStoryboardVerdict('{"ok":false,"problems":["produk tidak terverifikasi"]}')).qc, 'unverified');
  assert.deepEqual(classifyStoryboardVerdict(parseStoryboardVerdict('{"ok":false,"problems":["warna beda","produk tidak terverifikasi"]}')),
    { qc: 'fix', problems: ['warna beda'] });
  assert.equal(classifyStoryboardVerdict(parseStoryboardVerdict('{"ok":true,"problems":[]}')).qc, 'pass');
});

test('qc-regen: gate jujur — pemilik hanya sesudah regenerate otomatis habis', () => {
  const ready = SCENE_ORDER.map(key => ({ key, state: 'ready', qc: 'pass' as const, owner: 'pending' as const, qcAttempts: 0 }));
  const fix = (qcAttempts: number) => ready.map(s => s.key === 'hook'
    ? { ...s, qc: 'fix' as const, qcAttempts, qcReason: 'warna beda' } : s);
  const retrying = storyboardGate(fix(1), 'auto');
  assert.equal(retrying.ok, false);
  assert.match(retrying.ok ? '' : retrying.detail, /digambar ulang otomatis/);
  assert.doesNotMatch(retrying.ok ? '' : retrying.detail, /perlu keputusan pemilik/);
  const exhausted = storyboardGate(fix(3), 'auto');
  assert.match(exhausted.ok ? '' : exhausted.detail, /perlu keputusan pemilik/);
  const unverified = storyboardGate(ready.map(s => s.key === 'hook' ? { ...s, qc: 'unverified' as const } : s), 'auto');
  assert.match(unverified.ok ? '' : unverified.detail, /mencoba lagi otomatis/);
  assert.doesNotMatch(unverified.ok ? '' : unverified.detail, /perlu keputusan pemilik/);
});

test('qc-regen: Sepatu macet lama hidup lagi, budget QC terpisah, eskalasi hanya retry habis', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-qc-regen-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: '7'.repeat(64) });
  const draftId = '11111111-1111-4111-8111-111111111111';
  const productId = '22222222-2222-4222-8222-222222222222';
  seedWorkspaceRow([], {
    profiles: [{ name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', id: 'diana', tiktokUsername: 'diana.livina' }],
    activeProfileId: 'diana',
    productionProfiles: [
      // Stale disabled owner-mode duplicate first: must not win over the
      // enabled auto profile for this draft's account.
      { accountId: 'browser:diana.livina', businessProfileId: 'diana', tiktokUsername: 'diana.livina',
        videosPerDay: 3, duration: '10', resolution: '360p', recommendedTimes: ['09:00'], enabled: false, storyboardMode: 'owner' },
      { accountId: 'browser:diana.livina', businessProfileId: 'diana', tiktokUsername: 'diana.livina',
        videosPerDay: 3, duration: '10', resolution: '360p', recommendedTimes: ['09:00'], enabled: true }],
    drafts: [{ id: draftId, profileId: 'diana', tiktokAccountId: 'browser:diana.livina',
      caption: 'Sepatu flat elegan #fashion', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      brief: { title: 'Sepatu Flat Wanita', persona: 'AFFILIATOR', goal: 'Jualan', audience: 'Wanita',
        tone: 'Semangat', duration: '10', restrictions: '-', cadence: 'Harian', cta: 'Keranjang kuning' },
      product: { id: productId, persona: 'AFFILIATOR', category: 'Fashion', name: 'Sepatu Flat Wanita',
        knowledge: 'Flat elegan kasual', target: '', shopId: '', weight: 10, profileId: 'diana' } }],
  });
  const { addMedia } = await import('../src/lib/media');
  assert.ok('id' in addMedia('admin', { kind: 'product', profile: 'diana', target: productId, image: png }));
  const store = await import('../src/lib/storyboard-store');
  assert.equal(store.storyboardModeForDraft(draftId), 'auto', 'profil aktif auto menang atas duplikat owner nonaktif');
  store.ensureStoryboard(draftId);
  const hookOf = () => store.storyboardScenes(draftId).find(s => s.key === 'hook')!;

  // Draw every scene; no Gemini -> unverified, no redraw, no budget spent,
  // and the gate does not ask the owner.
  for (let i = 0; i < 6; i++) {
    const claimed = store.claimStoryboardScene('VM-TEST');
    assert.ok(claimed);
    await store.finishStoryboardScene(claimed.id, png, claimed.leaseToken, { machine: 'VM-TEST' });
  }
  assert.ok(store.storyboardScenes(draftId).every(s =>
    s.state === 'ready' && s.qc === 'unverified' && s.attempts === 0 && s.qcAttempts === 0));
  assert.equal(store.claimStoryboardScene('VM-TEST'), undefined, 'unverified tidak digambar ulang');
  const gate1 = store.storyboardGateForDraft(draftId);
  assert.match(gate1.ok ? '' : gate1.detail, /mencoba lagi otomatis/);
  assert.doesNotMatch(gate1.ok ? '' : gate1.detail, /perlu keputusan pemilik/);

  // Proven mismatch: redrawn automatically with the QC reason in the
  // prompt; approving a differing product is refused while budget remains.
  const fixAsk = async () => '{"ok":false,"problems":["warna sepatu beda"]}';
  for (let round = 1; round <= 3; round++) {
    const verdict = await store.runStoryboardQc(hookOf().id, fixAsk);
    assert.equal(verdict.qc, 'fix');
    const hook = hookOf();
    assert.equal(hook.state, 'queued', `round ${round}: regenerate otomatis`);
    assert.equal(hook.qcAttempts, round);
    assert.equal(hook.attempts, 0, 'budget Flow tidak ikut terbakar QC');
    const claimed = store.claimStoryboardScene('VM-TEST');
    assert.equal(claimed?.id, hook.id);
    assert.match(claimed!.prompt, /QC FIX REQUIRED/);
    assert.match(claimed!.prompt, /warna sepatu beda/);
    await store.finishStoryboardScene(claimed!.id, png, claimed!.leaseToken, { machine: 'VM-TEST' });
  }
  // Budget exhausted after 3 automatic regenerations: now it escalates
  // (revival qc-hook-24des-v40 already used for this scene; the one-time
  // revival itself is covered in tests/qc-hook-24des.test.ts).
  const revivalDb = new DatabaseSync(process.env.ASKO_DB_PATH!);
  revivalDb.prepare(`UPDATE asiko_storyboard_scene SET qc_revival='qc-hook-24des-v40' WHERE id=?`).run(hookOf().id);
  revivalDb.close();
  const verdict = await store.runStoryboardQc(hookOf().id, fixAsk);
  assert.equal(verdict.qc, 'fix');
  assert.equal(hookOf().state, 'ready');
  assert.equal(hookOf().qcAttempts, 3);
  const gate2 = store.storyboardGateForDraft(draftId);
  assert.match(gate2.ok ? '' : gate2.detail, /perlu keputusan pemilik/);
  assert.equal(store.approveStoryboardDraft(draftId), false, 'approve-all tidak meloloskan QC fix');
  assert.equal(store.approveStoryboardScene(hookOf().id), false, 'audit 20 Des: produk beda foto tidak pernah disetujui, walau budget habis');

  // Legacy stuck row (shared counter exhausted, fallback composite):
  // revives automatically on the next gate poll.
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare(`UPDATE asiko_storyboard_scene SET state='ready', qc='fix', owner='pending',
    source='server-fallback', attempts=3, qc_attempts=0, qc_reason='Fallback foto produk yang sama'
    WHERE draft_id=? AND scene_key='detail'`).run(draftId);
  db.close();
  store.storyboardGateForDraft(draftId);
  const detail = store.storyboardScenes(draftId).find(s => s.key === 'detail')!;
  assert.equal(detail.state, 'queued', 'fallback lama digambar ulang otomatis di Flow');
  assert.equal(detail.qcAttempts, 1);
  assert.equal(detail.attempts, 0, 'budget gambar Flow segar per siklus QC');

  // Platform trouble is infra: requeue, drawing budget untouched.
  const claimed = store.claimStoryboardScene('VM-TEST');
  assert.equal(claimed?.id, detail.id);
  const failed = await store.failStoryboardScene(detail.id, 'flow_usage_limit', claimed!.leaseToken);
  assert.ok('retry' in failed && failed.retry && 'infra' in failed && failed.infra);
  const after = store.storyboardScenes(draftId).find(s => s.key === 'detail')!;
  assert.equal(after.state, 'queued');
  assert.equal(after.attempts, 0);
});

test('qc-regen: rilis connector dan brief naik bersama', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122402');
  assert.match(read('connector/brief-version.mjs'), /flow-ready-24des-v41/);
  assert.match(read('src/lib/connector-brief.ts'), /flow-ready-24des-v41/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122402/);
});
