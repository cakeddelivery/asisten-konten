import assert from 'node:assert/strict';
import test from 'node:test';
import { characterModeLine, composeKnowledge, hookVariants, knowledgeCompleteness,
  rotationPreview, rotationShare, simulateCredits, thumbnailVariants, wizardSteps } from '../src/lib/kocu-adoption';
import type { Product } from '../src/lib/catalog';

const product = (id: string, weight: number): Product => ({ id, persona: 'AFFILIATOR', category: 'Fashion',
  name: id, knowledge: 'k', target: '', shopId: '', weight });

test('simulator kredit: per video/hari/minggu/bulan dan saldo', () => {
  // Brief terkunci 10 detik = 5 scene x generate 4 detik.
  const sim = simulateCredits({ duration: '10', resolution: '720p', videosPerDay: 3, balance: 200 });
  assert.equal(sim.perVideo, 60); assert.equal(sim.perDay, 180);
  assert.equal(sim.perWeek, 1260); assert.equal(sim.perMonth, 5400);
  assert.equal(sim.videosFromBalance, 3); assert.equal(sim.daysFromBalance, 1);
  assert.equal(sim.balanceEnoughForDay, true);
  assert.equal(simulateCredits({ duration: '10', resolution: '360p', videosPerDay: 3 }).perVideo, 20);
  assert.equal(simulateCredits({ duration: '8', resolution: '360p', videosPerDay: 1 }).perVideo, 20);
});

test('wizard 3 langkah menandai yang sudah beres', () => {
  const steps = wizardSteps({ profileName: 'Diana', persona: 'AFFILIATOR', products: 7, scheduled: 0, autopilot: true });
  assert.deepEqual(steps.map(step => step.done), [true, true, true]);
  assert.deepEqual(wizardSteps({ products: 0, scheduled: 0 }).map(step => step.done), [false, false, false]);
});

test('Product Knowledge terstruktur tergabung dan terhitung', () => {
  const extra = { benefits: 'adem', audience: 'ibu muda', serviceArea: 'Lamongan' };
  const text = composeKnowledge('Gamis rayon.', extra);
  assert.match(text, /Manfaat: adem/); assert.match(text, /Target pembeli: ibu muda/);
  assert.deepEqual(knowledgeCompleteness(extra), { filled: 3, total: 8 });
});

test('Character Studio: mode + lock masuk instruksi visual', () => {
  assert.match(characterModeLine('faceless'), /Faceless/);
  assert.match(characterModeLine('hands', 'hijab pastel, senyum hangat'), /CHARACTER LOCK.*hijab pastel/);
  assert.match(characterModeLine('model'), /Model in frame/);
});

test('rotasi berbobot: produk prioritas lebih sering, bobot 0 tidak tampil', () => {
  const products = [product('a', 3), product('b', 1), product('c', 0)];
  const order = rotationPreview(products, 8).map(item => item.id);
  assert.equal(order.filter(id => id === 'a').length, 6);
  assert.equal(order.filter(id => id === 'b').length, 2);
  assert.ok(!order.includes('c'));
  assert.equal(rotationShare(products)[0].share, 0.75);
});

test('hook/tren dan thumbnail A/B tanpa metrik palsu', () => {
  const hooks = hookVariants('Gamis Jasmine', ['auto checkout']);
  assert.ok(hooks.length >= 4); assert.ok(hooks.some(hook => hook.includes('auto checkout')));
  const variants = thumbnailVariants('Gamis Jasmine');
  assert.deepEqual(variants.map(item => item.id), ['A', 'B']);
  assert.notEqual(variants[0].hook, variants[1].hook);
  assert.ok(!JSON.stringify(variants).match(/views|CTR|cuan/i));
});

test('storyboard hook still menjadi frame pertama Flow', async () => {
  const { buildScenes, referenceImages } = await import('../connector/flow-prompt.mjs');
  assert.equal(referenceImages({ character: '', characterPhoto: 'c.jpg', productPhoto: 'p.jpg', backgroundPhoto: '', firstFramePhoto: 'hook.jpg' })[0], 'hook.jpg');
  const plan = buildScenes({ title: 'Gamis Jasmine', goal: 'jual', audience: 'ibu', tone: 'Ramah', persona: 'AFFILIATOR',
    restrictions: '-', cta: 'Keranjang kuning', voice: 'female', firstFrameReference: 'hook.jpg',
    characterDirection: 'Hands-only presentation. CHARACTER LOCK: hijab pastel',
    product: { name: 'Gamis Jasmine', knowledge: 'rayon adem', category: 'Fashion' } }, { duration: 10 });
  assert.ok(plan.scenes.length > 0);
  assert.equal(plan.scenes[0].reference_images?.[0], 'hook.jpg');
  assert.match(plan.scenes[0].prompt, /FIRST FRAME.*image-to-video/);
  assert.match(plan.scenes[0].prompt, /CHARACTER LOCK/);
});
