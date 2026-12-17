import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AUTOPILOT_ANGLES, AUTOPILOT_LEAD_MS, planAutopilot, rewriteRepeatedDrafts, runAutopilot, withCommentInvite, writeAutopilotDraft } from '../src/lib/autopilot';
import { readPayload, writePayload } from '../src/lib/workspace-store';
import { workspaceSchema, type WorkspaceData } from '../src/lib/workspace-data';

// 4 Dec 2026, 10:00 WIB.
const NOW = Date.parse('2026-12-04T10:00:00+07:00');
const product = { id: '11111111-1111-4111-8111-111111111111', persona: 'AFFILIATOR' as const, category: 'Fashion', name: 'Mukena Safwah Rayon Premium',
  knowledge: 'Mukena jumbo rayon premium, adem, tidak menerawang, dengan tas.', target: 'https://vt.tokopedia.com/t/ZS95hVJBSBMqv-atKNw/', shopId: '', weight: 1, profileId: 'diana' };
const second = { ...product, id: '22222222-2222-4222-8222-222222222222', name: 'Gamis Katun Diana', knowledge: 'Gamis katun lembut, busui friendly.' };

function workspace(change: Partial<WorkspaceData> = {}, autopilot = true): WorkspaceData {
  return workspaceSchema.parse({
    profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' }, drafts: [], plan: 'BUSINESS',
    profiles: [{ id: 'diana', name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', tiktokAccountId: 'tt-diana' }], activeProfileId: 'diana',
    products: [product, second],
    productionProfiles: [{ accountId: 'tt-diana', videosPerDay: 3, duration: '15', resolution: '720p', recommendedTimes: ['12:00', '19:00', '21:00'], enabled: true, ...(autopilot ? { autopilot: true } : {}) }],
    ...change,
  });
}

test('Autopilot plans the posting times that are far enough ahead, today and tomorrow, rotating products', () => {
  const { slots, problems } = planAutopilot(workspace(), NOW, 10);
  // 12:00 today is only 2 hours away (less than the lead time); 19:00 and 21:00 today and all three tomorrow remain.
  assert.ok(AUTOPILOT_LEAD_MS > 2 * 3600_000);
  assert.deepEqual(slots.map(slot => slot.scheduledAt), ['2026-12-04T12:00:00.000Z', '2026-12-04T14:00:00.000Z',
    '2026-12-05T05:00:00.000Z', '2026-12-05T12:00:00.000Z', '2026-12-05T14:00:00.000Z']);
  assert.deepEqual(problems, {});
  const names = slots.map(slot => slot.product.name);
  assert.ok(names.includes(product.name) && names.includes(second.name), 'both products take turns');
  assert.ok(slots.every(slot => slot.profile.id === 'diana' && slot.accountId === 'tt-diana'));
});

test('Autopilot leaves times that already have a video, counts hand-made videos, and writes a few per run', () => {
  const taken = { id: '33333333-3333-4333-8333-333333333333', caption: 'Video manual', scheduledAt: '2026-12-05T05:00:00.000Z', tiktokAccountId: 'tt-diana', profileId: 'diana',
    brief: { title: 'Manual', persona: 'AFFILIATOR', goal: 'x', audience: 'y', tone: 'Ramah', duration: '15', restrictions: 'z', cadence: 'c', cta: 'Keranjang kuning' } };
  const { slots } = planAutopilot(workspace({ drafts: [taken] as WorkspaceData['drafts'] }), NOW, 10);
  assert.ok(!slots.some(slot => slot.scheduledAt === taken.scheduledAt));
  assert.equal(slots.filter(slot => slot.scheduledAt.startsWith('2026-12-05')).length, 2, 'tomorrow: 3 a day, one made by hand');
  assert.equal(planAutopilot(workspace(), NOW).slots.length, 3, 'a run writes at most three');
});

test('Autopilot does nothing when it is off, and says why it cannot run', () => {
  assert.equal(planAutopilot(workspace({}, false), NOW).slots.length, 0);
  const empty = planAutopilot(workspace({ products: [] }), NOW);
  assert.equal(empty.slots.length, 0);
  assert.equal(empty.problems['tt-diana'], 'no_products');
});

test('a run writes the drafts into the stored workspace with AI copy, no price, a comment invitation and varied hashtags', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-autopilot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_DB_PATH: join(dir, 'asko.sqlite'), ASKO_STORAGE_KEY: '1'.repeat(64) });
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.exec('CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
  db.prepare('INSERT INTO workspace VALUES (1,1,?)').run(writePayload(workspace()));
  db.close();
  const prompts: string[] = [];
  const write = async (messages: { role: string; content: string }[]) => {
    prompts.push(messages.map(m => m.content).join('\n'));
    return /copywriter/.test(messages[0].content)
      ? JSON.stringify({ hook: 'Sholat jadi lebih adem?', body: 'Bahan rayon premium, tidak menerawang.', cta: 'Kamu suka warna apa? Tulis di komentar ya. Cek keranjang kuning.', hashtags: ['#mukena', '#fyp', '#mukenarayon', '#mukenatravel'] })
      : JSON.stringify({ lines: ['Mukena ini adem banget', 'Bahannya rayon premium', 'Tidak menerawang sama sekali', 'Kamu pilih warna apa? Komen ya', 'Cek keranjang kuning sekarang'], product_notes: 'Mukena rayon premium yang adem.' });
  };
  assert.equal(await runAutopilot(NOW, write), 3);
  const row = new DatabaseSync(process.env.ASKO_DB_PATH!, { readOnly: true }).prepare('SELECT version, payload FROM workspace WHERE id=1').get() as { version: number; payload: Uint8Array };
  const data = readPayload(row.payload);
  assert.equal(row.version, 2);
  assert.equal(data.drafts.length, 3);
  for (const draft of data.drafts) {
    assert.equal(draft.tiktokAccountId, 'tt-diana');
    assert.equal(draft.profileId, 'diana');
    assert.equal(draft.automatedAt, NOW);
    assert.equal(draft.brief.duration, '15');
    assert.equal(draft.brief.cta, 'Keranjang kuning');
    assert.ok(!/#fyp/i.test(draft.caption), 'generic hashtags are dropped');
    assert.ok(draft.direction?.lines.some(line => /komen/i.test(line)));
  }
  assert.ok(prompts.some(text => /berkomentar/.test(text)) && prompts.some(text => /Tanpa menyebut harga/.test(text)));
  // The second and third captions are asked to vary from the hashtags already used.
  assert.ok(prompts.some(text => /paling banyak 2 hashtag dari daftar ini: .*#mukenarayon/.test(text)));
  // A second run at the same moment finds the next slots (tomorrow) and never doubles a time.
  assert.equal(await runAutopilot(NOW, write), 2);
  const after = readPayload((new DatabaseSync(process.env.ASKO_DB_PATH!, { readOnly: true }).prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array }).payload);
  const times = after.drafts.map(item => item.scheduledAt);
  assert.equal(new Set(times).size, 5);
  assert.equal(await runAutopilot(NOW, write), 0, 'every time is planned now');
});

test('without the AI the template caption still invites comments, above its hashtags', () => {
  assert.equal(withCommentInvite('Mukena adem.\n\nCek keranjang kuning.\n\n#mukena #rayon'),
    'Mukena adem.\n\nCek keranjang kuning.\n\nMenurut kamu cocok buat siapa? Tulis di komentar, ya.\n\n#mukena #rayon');
});

test('three videos of the same product are three different videos, also without the AI', async () => {
  const { buildScenes } = await import('../connector/flow-prompt.mjs');
  const one = workspace({ products: [product] });
  const { slots } = planAutopilot(one, NOW, 3);
  assert.equal(slots.length, 3);
  assert.deepEqual(slots.map(slot => slot.angle), [0, 1, 2]);
  const noAi = async () => undefined;
  const drafts = await Promise.all(slots.map(slot => writeAutopilotDraft(slot, [], noAi, NOW)));
  assert.equal(new Set(drafts.map(draft => draft.brief.goal)).size, 3, 'another message each time');
  assert.equal(new Set(drafts.map(draft => draft.caption)).size, 3, 'another caption each time');
  const prompts = drafts.map(draft => JSON.stringify(buildScenes({ ...draft.brief, direction: draft.direction }).scenes.map((scene: { prompt: string }) => scene.prompt)));
  assert.equal(new Set(prompts).size, 3, 'another script for Flow each time');
  // The spoken lines really reach the script (they fit the timeline), and the call to action stays.
  drafts.forEach((draft, index) => assert.ok(prompts[index].includes(draft.direction!.lines[0]), 'line used: ' + draft.direction!.lines[0]));
  assert.ok(prompts.every(prompt => /keranjang kuning|komen|komentar|checkout|simpan/i.test(prompt)), 'every video ends on a rotated CTA');
  // A 10-second video has one beat between hook and call to action: it says a fact of the product (here: rayon,
  // jumbo, tidak menerawang), and the angle's line when the product has none.
  const short = buildScenes({ ...drafts[0].brief, duration: '10', direction: { lines: [AUTOPILOT_ANGLES[2].lines[0]], product_notes: '' } }, { duration: 10 });
  assert.match(JSON.stringify(short.speech), /Bahannya rayon, adem\.|Ada ukuran jumbo!|Nggak nerawang, aman!/);
  const plain = buildScenes({ ...drafts[0].brief, product: { name: 'Mukena Safwah', knowledge: '' }, duration: '10', direction: { lines: [AUTOPILOT_ANGLES[2].lines[0]], product_notes: '' } }, { duration: 10 });
  assert.ok(JSON.stringify(plain.scenes).includes(AUTOPILOT_ANGLES[2].lines[0]));
});

test('drafts written before angles, still waiting to render, are rewritten so they differ', async () => {
  const one = workspace({ products: [product] });
  const { slots } = planAutopilot(one, NOW, 3);
  const old = await Promise.all(slots.map(slot => writeAutopilotDraft({ ...slot, angle: 0 }, [], async () => undefined, NOW)));
  // The old brief: "Kenalkan <name>", the same caption three times, no script.
  for (const draft of old) { draft.brief.goal = 'Kenalkan ' + product.name; delete draft.direction; draft.caption = 'Sama persis #mukena'; }
  const data = workspaceSchema.parse({ ...one, drafts: old });
  const started = new Set([data.drafts[2].id]);
  assert.equal(rewriteRepeatedDrafts(data, NOW, started), 1, 'the first stays as it is, a started render is left alone');
  assert.equal(data.drafts[0].caption, 'Sama persis #mukena');
  assert.notEqual(data.drafts[1].caption, 'Sama persis #mukena');
  assert.ok(data.drafts[1].direction?.lines.length);
  assert.equal(data.drafts[2].caption, 'Sama persis #mukena');
  assert.ok(workspaceSchema.safeParse(data).success);
  assert.equal(rewriteRepeatedDrafts(data, NOW, started), 0, 'once only');
});

test('Autopilot matches OAuth and browser IDs only through a known username, and prefers the profile with products', () => {
  const data = workspace({
    profiles: [
      { id: 'cak-ed', name: 'Cak Ed Delivery', persona: 'UMKM_OFFLINE', category: 'Jasa', address: 'Lamongan', hours: '07.00-22.00', tiktokAccountId: 'browser:diana.livina' },
      { id: 'diana', name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', tiktokAccountId: 'browser:diana.livina' },
    ] as WorkspaceData['profiles'],
    productionProfiles: [{ accountId: 'oauth-open-id', videosPerDay: 3, duration: '15', resolution: '720p', recommendedTimes: ['19:00'], enabled: true, autopilot: true }],
  });
  const matched = planAutopilot(data, NOW, 3, [{ accountId: 'oauth-open-id', username: 'diana.livina' }]);
  assert.deepEqual(matched.problems, {});
  assert.ok(matched.slots.length > 0);
  assert.ok(matched.slots.every(slot => slot.profile.id === 'diana'));
  const unknown = planAutopilot(data, NOW, 3, [{ accountId: 'oauth-open-id', username: 'versho_7' }]);
  assert.equal(unknown.slots.length, 0);
  assert.equal(unknown.problems['oauth-open-id'], 'no_business_profile');
  assert.match(unknown.diagnostics['oauth-open-id'].detail, /@versho_7/);
  assert.match(unknown.diagnostics['oauth-open-id'].detail, /Diana \(@diana\.livina\)/);
  assert.doesNotMatch(unknown.diagnostics['oauth-open-id'].detail, /oauth-open-id/);
});
