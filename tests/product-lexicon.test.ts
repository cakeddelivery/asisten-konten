import assert from 'node:assert/strict';
import test from 'node:test';
import { KINDS, captionCta, ctaLineFor, misfit, productKind, wornSlot } from '../connector/product-lexicon.mjs';
import { buildScenes, videoDurations } from '../connector/flow-prompt.mjs';
import { foodScript } from '../connector/food-review.mjs';
import { aiCaption, aiVideoDirection } from '../src/lib/ai-copywriter';
import { contentCaption } from '../src/lib/content-caption';
import { personaCTAs } from '../src/lib/domain';
import { cleanTrendWords, parseTrendWords, trendRule } from '../src/lib/trend-words';

const look = 'a young woman in a navy blue hijab, a black blazer over a white blouse and black trousers';
const base = { goal: 'Kenalkan produk', audience: 'Warga sekitar', tone: 'Ramah', restrictions: '', cta: 'Keranjang kuning', duration: '15' };

test('Asiko reads what is sold from the name, the profile category and the persona', () => {
  assert.equal(productKind({ persona: 'UMKM_OFFLINE', category: 'Kuliner', name: 'Es Teh Jumbo' }), 'minuman');
  assert.equal(productKind({ persona: 'UMKM_OFFLINE', category: 'Kuliner', name: 'Es Dawet Ayu' }), 'minuman');
  assert.equal(productKind({ persona: 'UMKM_OFFLINE', category: 'Kuliner', name: 'Nasi Goreng Kampung' }), 'makanan');
  // A menu item the rules do not know is still food in a culinary profile.
  assert.equal(productKind({ persona: 'UMKM_OFFLINE', category: 'Kuliner', name: 'Spesial Bu Sri' }), 'makanan');
  assert.equal(productKind({ persona: 'SELLER', category: 'Fashion', name: 'Gamis Rayon Polos' }), 'fashion');
  assert.equal(productKind({ persona: 'SERVICE', category: 'Lainnya', name: 'Servis AC Rumah' }), 'jasa');
  assert.equal(productKind({ persona: 'SELLER', category: 'Kecantikan', name: 'Serum Wajah Glowing' }), 'kecantikan');
  assert.equal(productKind({ persona: 'SELLER', category: 'Lainnya', name: 'Tumbler Stainless' }), 'barang');
});

test('words that do not fit the product are caught: a drink is never "bagus", food is never "dipakai"', () => {
  assert.equal(misfit('Aku coba ya. Hmm, bagus!', 'minuman'), 'bagus');
  assert.equal(misfit('Enak banget dimakan pas hujan', 'minuman'), 'dimakan');
  assert.equal(misfit('Tiap hari aku pakai.', 'makanan'), 'pakai');
  assert.equal(misfit('Seger banget, dinginnya pas!', 'minuman'), undefined);
  assert.equal(misfit('Gurihnya nendang!', 'makanan'), undefined);
  // Only whole words: "pakaian" is not "pakai".
  assert.equal(misfit('Pakaiannya rapi', 'makanan'), undefined);
});

test("every kind's own lines, hooks and calls to action fit that kind", () => {
  for (const [id, kind] of Object.entries(KINDS) as [string, { lines?: Record<string, string[]>; hooks?: Record<string, string[]>; cta?: Record<string, string[]>; caption?: Record<string, string> }][]) {
    const texts = [...Object.values(kind.lines ?? {}).flat(), ...Object.values(kind.hooks ?? {}).flat(), ...Object.values(kind.cta ?? {}).flat(), ...Object.values(kind.caption ?? {})];
    for (const text of texts) assert.equal(misfit(text, id), undefined, `${id}: "${text}"`);
  }
  assert.match(ctaLineFor('makanan', 'Lokasi outlet', 'x') ?? '', /mampir|lokasi/i);
  assert.match(captionCta('minuman', 'WhatsApp'), /WhatsApp/);
});

test('every kind gives a valid video at every length, with lines that fit the kind', () => {
  const names: Record<string, string> = { makanan: 'Nasi Goreng Kampung', minuman: 'Es Kopi Susu Aren', kecantikan: 'Serum Wajah Glowing', fashion: 'Gamis Rayon Polos',
    kesehatan: 'Jamu Kunyit Asam Botol', elektronik: 'Earphone Bluetooth', rumah_tangga: 'Panci Anti Lengket', kerajinan: 'Tas Anyaman Rotan',
    otomotif: 'Helm Half Face', jasa: 'Servis AC Rumah', pendidikan: 'Les Privat Matematika', hospitality: 'Homestay Dekat Pantai', hiburan: 'Sewa PS5 Harian', barang: 'Tumbler Stainless' };
  for (const kind of Object.keys(KINDS)) {
    for (const persona of ['SELLER', 'AFFILIATOR', 'SERVICE', 'UMKM_OFFLINE']) {
      for (const duration of videoDurations) {
        // The call to action is one the persona may choose (the dashboard refuses any other).
        for (const cta of personaCTAs[persona]) {
        const brief = { ...base, title: names[kind], persona, kind, cta, seed: 'draft-' + duration };
        const plan = buildScenes(brief, { duration, look });
        assert.ok(!plan.error, `${kind}/${persona}/${duration}: ${plan.error}`);
        assert.equal(plan.scenes.reduce((sum: number, scene: { duration: number; finalDuration?: number }) => sum + (scene.finalDuration ?? scene.duration), 0), duration);
        const lines = plan.scenes.flatMap((scene: { prompt: string }) => [...scene.prompt.matchAll(/says in Indonesian, "([^"]+)"/g)].map(m => m[1]));
        for (const line of lines) assert.equal(misfit(line, kind), undefined, `${kind}/${persona}/${cta}/${duration}: "${line}"`);
        }
      }
    }
  }
});

test('the face of the reference comes first; a worn fashion product replaces only its own part of the outfit', () => {
  const plain = buildScenes({ ...base, title: 'Tumbler Stainless', persona: 'SELLER' }, { duration: 15, look });
  const prompt = plain.scenes[0].prompt as string;
  assert.match(prompt, /FACE is identical to the reference \(highest priority\)/);
  assert.match(prompt, /navy blue/i, 'the reference clothes keep their colours');
  assert.doesNotMatch(prompt, /WARDROBE/);

  const gamis = buildScenes({ ...base, title: 'Gamis Rayon Polos', persona: 'SELLER', product: { name: 'Gamis Rayon Polos', knowledge: 'Gamis rayon warna sage green, polos, busui friendly' } }, { duration: 15, look });
  const worn = gamis.scenes.map((scene: { prompt: string }) => scene.prompt).join('\n');
  assert.match(worn, /WARDROBE: .*WEARS Gamis Rayon Polos/);
  assert.match(worn, /the hijab or hair, and the rest of the outfit\) stays as in the reference/);
  assert.match(worn, /wears the product being sold as the whole outfit/);
  assert.doesNotMatch(worn, /colours are exact and never drift/, 'the reference clothes colours are not locked when the product replaces them');

  assert.equal(wornSlot('fashion', 'Pashmina Ceruty')?.slot, 'hijab');
  assert.equal(wornSlot('fashion', 'Sneakers Putih')?.slot, 'feet');
  assert.equal(wornSlot('fashion', 'Tas Selempang'), undefined, 'a bag is carried, not worn');
  assert.equal(wornSlot('kecantikan', 'Serum Wajah'), undefined);
});

test('the product photo, read as words, decides what the worn or shown product looks like (not the reference clothes)', () => {
  const productLook = 'A long purple gamis with a black floral print, long sleeves, a front zip for nursing and a matte flowing fabric.';
  const gamis = buildScenes({ ...base, title: 'Gamis Busui', persona: 'AFFILIATOR', product: { name: 'Gamis Busui by Hafsha Fashion', knowledge: '', look: productLook } }, { duration: 15, look });
  for (const scene of gamis.scenes as { prompt: string }[]) {
    assert.match(scene.prompt, /it looks like this: A long purple gamis with a black floral print/);
    assert.match(scene.prompt, /the clothes in the reference are NOT worn/);
    assert.match(scene.prompt, /never the colours of the reference image's clothes/);
  }
  const tumbler = buildScenes({ ...base, title: 'Tumbler', persona: 'SELLER', product: { name: 'Tumbler Stainless', look: 'A matte sage green steel tumbler with a bamboo lid.' } }, { duration: 15, look });
  assert.match(tumbler.scenes[0].prompt as string, /THE PRODUCT: Tumbler( Stainless)? looks exactly like this, the same in every clip: A matte sage green steel tumbler with a bamboo lid\./);
  const none = buildScenes({ ...base, title: 'Tumbler', persona: 'SELLER', product: { name: 'Tumbler Stainless' } }, { duration: 15, look });
  assert.doesNotMatch(none.scenes[0].prompt as string, /THE PRODUCT:/);
});

test('a culinary review of a drink is sipped and "seger"; food is bitten', () => {
  const food = { price: 8000, outlet: 'Warung Bu Sri', location: 'Pasar Gede', highlight: '' };
  const drink = foodScript({ persona: 'UMKM_OFFLINE', title: 'Es Dawet Ayu', product: { name: 'Es Dawet Ayu' }, food })!;
  assert.equal(drink.drink, true);
  const said = drink.shots.map((shot: { line: string }) => shot.line).join(' ');
  assert.match(said, /seruput|Seger/);
  assert.match(said, /satu gelas/);
  for (const shot of drink.shots) assert.equal(misfit(shot.line, 'minuman'), undefined, shot.line);
  assert.match(drink.shots[0].line, /Es Dawet/, 'the short name keeps the head of the name');
  const meal = foodScript({ persona: 'UMKM_OFFLINE', title: 'Nasi Goreng Kampung', product: { name: 'Nasi Goreng Kampung' }, food }, { dialect: 'jatim' })!;
  assert.equal(meal.drink, false);
  assert.match(meal.shots[0].line, /mangan Nasi Goreng/);
});

test('the template caption asks in the words of the product', () => {
  const product = (name: string, category: string) => ({ id: '00000000-0000-4000-8000-000000000000', persona: 'UMKM_OFFLINE', category, name, knowledge: 'Segar', target: '', shopId: '', weight: 1 });
  const brief = { ...base, title: 'x', persona: 'UMKM_OFFLINE', cta: 'Lokasi outlet', cadence: '-' } as Parameters<typeof contentCaption>[0];
  assert.match(contentCaption(brief, product('Es Teh Jumbo', 'Kuliner')), /ngadem/);
  assert.match(contentCaption(brief, product('Nasi Goreng Kampung', 'Kuliner')), /mampir makan/);
});

test('an AI caption with a word that does not fit is written again once, and dropped if it still does not fit', async () => {
  const brief = { ...base, title: 'Es Kopi Susu Aren', persona: 'SELLER' };
  const product = { name: 'Es Kopi Susu Aren', knowledge: 'Kopi susu gula aren, dingin.', category: 'Kuliner' };
  const prompts: string[] = [];
  const bad = '{"hook":"Kopi ini bagus banget!","body":"Seger dan creamy.","cta":"Cek keranjang kuning ya","hashtags":["kopisusu"]}';
  const good = '{"hook":"Seger banget, sumpah!","body":"Creamy, manisnya pas.","cta":"Cek keranjang kuning ya","hashtags":["kopisusu"]}';
  const caption = await aiCaption(brief, product, async messages => { prompts.push(messages.map(m => m.content).join('\n')); return prompts.length === 1 ? bad : good; });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /Jenis produk: Minuman/);
  assert.match(prompts[1], /bagus/);
  assert.ok(caption?.startsWith('Seger banget'));
  assert.equal(await aiCaption(brief, product, async () => bad), undefined);
  // Spoken lines that do not fit are left out.
  const direction = await aiVideoDirection(brief, product, async () => '{"lines":["Seger banget!","Tiap hari aku pakai.","Creamy, manisnya pas.","Kamu suka yang dingin?"],"product_notes":"Dingin."}');
  assert.deepEqual(direction?.lines, ['Seger banget!', 'Creamy, manisnya pas.', 'Kamu suka yang dingin?']);
});

test('viral words: unsafe words are dropped, and writers are told to use at most one, never in the call to action', () => {
  const words = cleanTrendWords({ words: [
    { word: 'Spill', meaning: 'bagikan info', example: 'Spill dong rasanya!' },
    { word: 'anjay', meaning: 'kaget', example: 'Anjay enak' },
    { word: 'spill', meaning: 'dobel', example: '' },
    { word: 'kata yang terlalu panjang sekali untuk jadi tren', meaning: '', example: '' },
    { word: 'Gacor', meaning: 'bagus sekali', example: '' },
    { word: 'Healing', meaning: 'jalan-jalan untuk menyegarkan pikiran', example: 'Healing tipis ke sini.' },
  ] });
  assert.deepEqual(words.map(item => item.word), ['Spill', 'Healing']);
  assert.deepEqual(parseTrendWords('Berikut:\n```json\n{"words":[{"word":"Cuan","meaning":"untung","example":"Cuan terus"}]}\n```').map(item => item.word), ['Cuan']);
  assert.match(trendRule(words), /PALING BANYAK SATU/);
  assert.match(trendRule(words), /jangan di kalimat ajakan/);
  assert.equal(trendRule([]), '');
});

test('the viral word list is kept on the server, a word can be switched off, and a month-old list is not used', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'asko-trend-'));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; rmSync(dir, { recursive: true, force: true }); });
  process.env.ASKO_DB_PATH = join(dir, 'test.sqlite');
  const { activeTrends, readTrends, saveTrends, setTrendDisabled } = await import('../src/lib/trend-store');
  const now = Date.parse('2026-12-05T10:00:00Z');
  assert.deepEqual(activeTrends(now), []);
  assert.equal(saveTrends([], [], now), false, 'an empty answer keeps the old list');
  saveTrends([{ word: 'Spill', meaning: 'bagikan', example: '' }, { word: 'Healing', meaning: 'santai', example: '' }], [{ title: 'Sumber', url: 'https://example.com' }, { title: 'x', url: 'javascript:alert(1)' }], now);
  assert.deepEqual(readTrends().sources.map(item => item.url), ['https://example.com'], 'only https sources');
  setTrendDisabled('Healing', true);
  assert.deepEqual(activeTrends(now).map(item => item.word), ['Spill']);
  assert.deepEqual(readTrends().disabled, ['healing']);
  assert.deepEqual(activeTrends(now + 32 * 86_400_000), [], 'too old');
  // A new list keeps a switch-off only for a word that is still on it.
  saveTrends([{ word: 'Healing', meaning: 'santai', example: '' }], [], now + 1);
  assert.deepEqual(activeTrends(now + 1), []);
  saveTrends([{ word: 'Cuan', meaning: 'untung', example: '' }], [], now + 2);
  assert.deepEqual(readTrends().disabled, []);
});

test('Autopilot gives a drink its own message and no "pakai" lines; goods keep the goods angles', async () => {
  const { autopilotBrief, goalOf, templateDirection } = await import('../src/lib/autopilot');
  const drink = { id: '11111111-1111-4111-8111-111111111111', persona: 'SELLER', category: 'Kuliner', name: 'Es Kopi Susu Aren 1 Liter', knowledge: 'Kopi susu gula aren botol.', target: '', shopId: '', weight: 1 };
  const slot = (product: typeof drink, angle: number) => ({ accountId: 'a', profile: { id: 'main', name: 'Toko' }, product, scheduledAt: '2026-12-05T12:00:00.000Z',
    production: { accountId: 'a', videosPerDay: 1, duration: '15', resolution: '720p', recommendedTimes: ['19:00'], enabled: true }, angle }) as unknown as Parameters<typeof templateDirection>[0];
  for (let angle = 0; angle < 6; angle++) {
    assert.equal(misfit(goalOf(slot(drink, angle)), 'minuman'), undefined, goalOf(slot(drink, angle)));
    assert.equal(templateDirection(slot(drink, angle)), undefined, 'the renderer speaks a drink\'s own lines');
  }
  assert.match(autopilotBrief(slot(drink, 0)).goal, /segar|minuman/);
  const tumbler = { ...drink, category: 'Rumah Tangga', name: 'Tumbler Stainless', knowledge: 'Tumbler 500ml.' };
  assert.ok(templateDirection(slot(tumbler, 1))?.lines.length);
});
