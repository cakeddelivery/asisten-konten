import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildFoodReview, dialectIds as connectorDialects, FOOD_AI_SHOTS, isFoodReview, terbilang } from '../connector/food-review.mjs';
import { createRenderer } from '../connector/flow-renderer.mjs';
import { DIALECTS, dialectIds, isKuliner, parsePrice } from '../src/lib/food';
import { foodPlan } from '../src/lib/food-plan';
import { assembleFoodReview, parseSilences, subtitlePieces, trimPoint } from '../src/lib/food-edit';
import { aiCaption, aiVideoDirection } from '../src/lib/ai-copywriter';
import { workspaceSchema } from '../src/lib/workspace-data';

const food = { price: 15000, outlet: 'Warung Mbah Mijan', location: 'Desa Balun', highlight: 'Kuliner unik hanya ada di Desa Balun', order: 'Pesen lewat Cak Ed Delivery, tak terno sampe omah!' };
const brief = { persona: 'UMKM_OFFLINE', title: 'Manuk Koak', product: { name: 'Manuk Koak' }, food, dialect: 'jatim', voice: 'male' };

test('a culinary review is always a hook and 8 shots in 3 scenes, each shot its own whole-second clip', () => {
  const built = buildFoodReview(brief, { dialect: 'jatim', voice: 'male', character: 'Cak Ed' });
  const plan = { ...built, edit: built.edit!, duration: built.duration! };
  assert.equal(plan.scenes.length, 9);
  assert.deepEqual(plan.edit.shots.map((s: { scene: number }) => s.scene), [0, 1, 1, 1, 2, 2, 2, 3, 3], 'hook | 3 | 3 | 2');
  for (const scene of plan.scenes) {
    assert.ok(Number.isInteger(scene.duration) && scene.duration >= 3 && scene.duration <= 10, 'Flow takes 3-10 whole seconds');
    assert.ok(scene.prompt.includes('East Javanese'), 'the dialect is in every scene');
    assert.deepEqual(scene.reference_images, ['asset:Cak Ed'], 'the same character in every shot');
  }
  assert.equal(plan.edit.shots[0].line, 'Rek, wes tau mangan Manuk Koak?');
  assert.equal(plan.edit.shots[0].speechStart, 0, 'the hook line is said on the first frame');
  assert.ok(plan.edit.shots.some((s: { line: string }) => s.line.includes('lima belas ribu')), 'the price is spoken in words');
  assert.ok(plan.edit.shots.every((s: { line: string }) => !/\d/.test(s.line)), 'no digits are read out');
  assert.equal(plan.edit.shots[8].line, food.order, 'the last line is how to order');
  assert.deepEqual(plan.edit.hookText, ['MANUK KOAK - CUMA Rp15.000?!', 'KULINER UNIK HANYA ADA DI DESA BALUN']);
  assert.equal(plan.edit.banner, 'PESEN LEWAT CAK ED DELIVERY');
  assert.deepEqual(plan.edit.shots.filter(s => s.insert).map(s => s.insert), ['outlet', 'product']);
  assert.equal(plan.estimatedCredits, plan.duration, 'default terkunci 360p: 1 kredit per detik');
  for (const shot of plan.edit.shots) assert.ok(shot.speechEnd <= shot.seconds - 0.4, 'every sentence ends inside its clip');
});

test('AI lines fill their shots in order; a line the planner cannot use is replaced by its template line', () => {
  const lines = ['Halo rek, aku nang Desa Balun saiki!', 'Iki warung legendaris, rek.', 'Menu andalane Manuk Koak!', 'Deloken, gedhe-gedhe rek.',
    'Harganya 15 ribu saja', '-', 'Pesen lewat Cak Ed Delivery yo!'];
  const plan = buildFoodReview({ ...brief, direction: { lines, product_notes: 'x' } }, { dialect: 'jatim' });
  const byId = Object.fromEntries(plan.edit!.shots.map((s: { id: string; line: string }) => [s.id, s.line]));
  assert.equal(byId.s1a, lines[0]);
  assert.equal(byId.s2b, 'Bumbune medok tenan, ambune uenak.', 'a number in a line: the template line instead');
  assert.equal(byId.s3a, 'Tak cobane yo... Uenak, ora lebay.', 'a placeholder is never said');
  assert.ok(byId.s2c.includes('lima belas ribu'), 'the price line is always ours');
  assert.equal(FOOD_AI_SHOTS.length, 7);
});

test('only a UMKM product with a price, an outlet and a place is a culinary review', () => {
  assert.equal(isFoodReview(brief), true);
  assert.equal(isFoodReview({ ...brief, persona: 'SELLER' }), false);
  assert.equal(isFoodReview({ ...brief, food: { ...food, price: 0 } }), false);
  assert.equal(isFoodReview({ ...brief, food: { ...food, outlet: '' } }), false);
  assert.equal(isKuliner('UMKM_OFFLINE', 'Kuliner'), true);
  assert.equal(isKuliner('UMKM_OFFLINE', 'Fashion'), false);
});

test('prices are read as people type them and said in words', () => {
  assert.equal(parsePrice('15000'), 15000);
  assert.equal(parsePrice('Rp15.000'), 15000);
  assert.equal(parsePrice('15rb'), 15000);
  assert.equal(parsePrice('15 ribu'), 15000);
  assert.equal(parsePrice('1,5jt'), 1500000);
  assert.equal(parsePrice('gratis'), 0);
  assert.deepEqual([12500, 1250000, 21000, 100000, 1000].map(terbilang), ['dua belas ribu lima ratus', 'satu juta dua ratus lima puluh ribu', 'dua puluh satu ribu', 'seratus ribu', 'seribu']);
  assert.deepEqual(dialectIds, connectorDialects, 'dashboard and connector know the same dialects');
  assert.equal(Object.keys(DIALECTS).length, dialectIds.length);
});

test('the server estimates the review from the same plan the connector films', () => {
  const plan = foodPlan(brief as Parameters<typeof foodPlan>[0]);
  assert.ok(plan);
  assert.equal(plan.clips, 9);
  assert.equal(plan.credits, buildFoodReview(brief, { voice: 'male', dialect: 'jatim' }).estimatedCredits);
  assert.equal(foodPlan({ ...brief, food: undefined } as Parameters<typeof foodPlan>[0]), undefined);
});

test('the writers say the real price in the caption and write seven lines in the dialect for the video', async () => {
  const product = { name: 'Manuk Koak', knowledge: 'Burung koak bumbu rica-rica dan goreng, empuk dan gurih.', food, dialect: 'jatim' };
  const prompts: string[] = [];
  const write = async (messages: { content: string }[]) => {
    prompts.push(messages.map(m => m.content).join('\n'));
    return prompts.length === 1
      ? '{"hook":"Manuk Koak cuma Rp15.000!","body":"Empuk, gurih, pedesnya pas.","cta":"Pesen lewat Cak Ed Delivery","hashtags":["manukkoak","kulinerlamongan"]}'
      : '```json\n{"lines":["a b","c d","e f","g h","i j","k l","m n"],"product_notes":"Burung koak bumbu rica."}\n```';
  };
  const base = { title: 'Manuk Koak', goal: 'review', audience: 'warga', persona: 'Cak Ed', cta: 'Lokasi outlet' };
  const caption = await aiCaption(base, product, write);
  assert.ok(prompts[0].includes('Rp15.000') && !prompts[0].includes('Tanpa menyebut harga'), 'a culinary caption names the real price');
  assert.ok(caption?.includes('#kulinerlamongan'));
  const direction = await aiVideoDirection(base, product, write);
  assert.ok(prompts[1].includes('Jawa Timuran') && prompts[1].includes('TEPAT 7'));
  assert.equal(direction?.lines.length, 7);
});

test('the workspace keeps the outlet details and the dialect; a culinary creator needs no outlet address of their own', () => {
  const data = {
    profile: { name: 'Cak Ed', persona: 'UMKM_OFFLINE', category: 'Kuliner', address: '', hours: '', dialect: 'jatim' }, drafts: [],
    products: [{ id: '11111111-1111-4111-8111-111111111111', persona: 'UMKM_OFFLINE', category: 'Kuliner', name: 'Manuk Koak', knowledge: 'Rica-rica', target: '', shopId: '', weight: 1, food }],
  };
  const parsed = workspaceSchema.parse(data);
  assert.equal(parsed.products?.[0].food?.price, 15000);
  assert.equal(parsed.profile.dialect, 'jatim');
  assert.equal(workspaceSchema.safeParse({ ...data, profile: { ...data.profile, category: 'Fashion' } }).success, false, 'other UMKM still need their outlet');
  assert.equal(workspaceSchema.safeParse({ ...data, profile: { ...data.profile, dialect: 'klingon' } }).success, false);
});

test('the edit trims silence after the last word, never a sentence, and splits subtitles into short pieces', () => {
  assert.deepEqual(parseSilences('silence_start: 0.1\nsilence_end: 0.4 | d\nsilence_start: 3.2\n'), [{ start: 0.1, end: 0.4 }, { start: 3.2 }]);
  assert.ok(Math.abs(trimPoint(5, [{ start: 3.2 }]) - 3.55) < 1e-9, 'trailing silence: cut a breath after the words');
  assert.equal(trimPoint(5, [{ start: 1, end: 2 }]), 5, 'a pause in the middle is not the end');
  assert.equal(trimPoint(5, [{ start: 3.2 }], true), 5, 'the bite shots keep their action');
  assert.equal(trimPoint(5, []), 5, 'a noisy stall without silence is kept whole');
  const pieces = subtitlePieces('Regane mung lima belas ribu, wes oleh sak porsi.', 0.3, 4.3);
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every(p => p.text.split(' ').length <= 5));
  assert.equal(pieces[0].start, 0.3);
  assert.ok(Math.abs(pieces[pieces.length - 1].end - 4.3) < 1e-9);
});

test('the connector films a culinary review as nine scenes in one Flow call', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-food-render-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [...Array(9).keys()].map(i => { const file = join(dir, `scene-${i}.mp4`); writeFileSync(file, Buffer.from([0, 0, 0, 12, 1, 2, 3, i])); return file; });
  let generated: Record<string, unknown>[] = [];
  const connect = async () => ({
    callTool: async ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
      const value = name === 'flow_status' ? { flow: { signedIn: true, inProject: true, credits_remaining: 500 } }
        : name === 'flow_generate' ? (generated = args.scenes as Record<string, unknown>[], { jobs: generated.map((_, i) => ({ id: 'j' + i })) })
        : { finished: true, jobs: files.map((file, i) => ({ id: 'j' + i, status: 'done', files: [file], credits: 3 })) };
      return { isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] };
    },
    close: async () => {},
  });
  const renderer = createRenderer({ output: dir, connect });
  const job = { id: 'abcdef12-1111-4111-8111-111111111111', duration: 30, resolution: '720p', brief: { ...brief, title: 'Manuk Koak', goal: 'x', audience: 'y', tone: 'Ramah', cta: 'Lokasi outlet' } };
  const rendered = await renderer.render(job, { id: 'a', cdpPort: 9333 });
  assert.equal(generated.length, 9);
  assert.equal(rendered.plan, 'Review kuliner');
  assert.equal(rendered.clips.length, 9);
});

test('the final review has the hook text, subtitles, banner and a backsound at -14 LUFS', { timeout: 120_000 }, async t => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { return t.skip('ffmpeg is not installed'); }
  const dir = mkdtempSync(join(tmpdir(), 'asko-food-edit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plan = foodPlan(brief as Parameters<typeof foodPlan>[0])!;
  const clips = plan.edit.shots.map((shot, i) => {
    const file = join(dir, `c${i}.mp4`);
    // A tone for the words, then silence to the end of the clip (what the edit trims).
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=720x1280:r=24:d=${shot.seconds}`, '-f', 'lavfi', '-i', `sine=f=440:d=${Math.max(1, shot.seconds - 1.5)}:r=48000`,
      '-af', 'apad', '-t', String(shot.seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
    return readFileSync(file);
  });
  const photo = join(dir, 'photo.jpg');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=800x600', '-frames:v', '1', photo]);
  const result = await assembleFoodReview(clips, plan.edit, { product: readFileSync(photo) });
  const final = join(dir, 'final.mp4');
  writeFileSync(final, result.video);
  const shotsTotal = plan.edit.shots.reduce((sum, shot) => sum + shot.seconds, 0);
  assert.ok(result.duration < shotsTotal, 'trailing silences are trimmed and scenes overlap in their dissolves');
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', final]).toString());
  assert.deepEqual(probe.streams.map((s: { codec_type: string }) => s.codec_type).sort(), ['audio', 'video']);
  assert.equal(probe.streams.find((s: { codec_type: string }) => s.codec_type === 'video').height, 1280);
  const loud = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-i', final, '-af', 'ebur128', '-f', 'null', '-']).stderr.toString();
  const integrated = Number(/I:\s+(-?[\d.]+) LUFS\s+Threshold/.exec(loud.slice(loud.lastIndexOf('Summary')))?.[1]);
  assert.ok(Math.abs(integrated + 14) <= 1.5, `loudness ${integrated} LUFS`);
});
