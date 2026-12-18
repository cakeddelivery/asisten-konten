import assert from 'node:assert/strict';
import test from 'node:test';
import { aiCaption, stripOwnerGreeting } from '../src/lib/ai-copywriter';
import { autopilotBrief } from '../src/lib/autopilot';
import { cleanCaption, contentCaption } from '../src/lib/content-caption';
import { COVER_MAX_LINES, COVER_MAX_LINE_CHARS, COVER_MAX_WORDS, coverHook, coverLines, sanitizeCoverHook, shortProductName } from '../src/lib/cover-art';
import { CTA_ROTATION } from '../connector/product-lexicon.mjs';

const PRICE = /\brp\.?\s?\d|\d+\s?(ribu|rb|k|juta|jt)\b|\bharga\b|\bdiskon\b|%/i;
const brief = { title: "Jas Hujan Gamis Syar'i Wanita", goal: 'nyaman dipakai saat hujan', audience: 'Penonton TikTok yang mencari Fashion',
  tone: 'Ramah', persona: 'AFFILIATOR', cta: 'Keranjang kuning', restrictions: 'Tanpa harga' };
const product = { name: "JAS HUJAN GAMIS SYAR'I Wanita Menggunakan Bahan PVC Tebal", knowledge: 'Bahan PVC tebal, kuat, elastis, rust-proof, pas di badan dan tetap anggun saat hujan.', category: 'Fashion' };

test('caption speaks as creator, never greets the account owner by name', async () => {
  assert.equal(stripOwnerGreeting('Hai Diana, aku nemu jas hujan ini.'), 'Aku nemu jas hujan ini.');
  assert.equal(stripOwnerGreeting('Hai bestie, aku nemu ini.'), 'Hai bestie, aku nemu ini.');
  const prompts: string[] = [];
  const caption = await aiCaption(brief, product, async messages => {
    prompts.push(messages.map(m => m.content).join('\n'));
    return JSON.stringify({ hook: 'Hai Diana, aku nemu jas hujan gamis syari yang pas di badan.',
      body: 'Bahannya PVC tebal dan tetap anggun saat hujan.', cta: 'Cek keranjang kuning ya.', hashtags: ['#JasHujan', '#GamisSyari'] });
  });
  assert.ok(caption && !/Hai Diana/.test(caption), caption);
  assert.match(prompts[0], /Sudut pandang KREATOR/);
  assert.match(prompts[0], /jangan menyapa nama pemilik akun/);
});

test('autopilot brief audience is viewers, never the profile name', () => {
  const slot = { profile: { id: 'diana', name: 'Diana' }, product: { ...product, persona: 'AFFILIATOR', knowledge: product.knowledge },
    production: { duration: '10', resolution: '720p' }, angle: 0 } as Parameters<typeof autopilotBrief>[0];
  const made = autopilotBrief(slot);
  assert.ok(!/Diana/.test(made.audience), made.audience);
  assert.match(made.audience, /Penonton TikTok/);
});

test('caption and CTA never name a price', async () => {
  let calls = 0;
  const caption = await aiCaption(brief, product, async () => {
    calls++;
    return JSON.stringify(calls === 1
      ? { hook: 'Harganya cuma Rp99 ribu, buruan!', body: 'Diskon besar hari ini.', cta: 'Cek harga di keranjang kuning.', hashtags: ['#JasHujan'] }
      : { hook: 'Jas hujan syari ini anggun banget saat hujan.', body: 'Bahannya PVC tebal, kuat, dan elastis.', cta: 'Cek keranjang kuning ya.', hashtags: ['#JasHujan'] });
  });
  assert.equal(calls, 2, 'price caption is rewritten once');
  assert.ok(caption && !PRICE.test(caption), caption);
  assert.ok(CTA_ROTATION.every((v: any) => !PRICE.test(`${v.line} ${v.short} ${v.caption}`)));
  assert.ok(!PRICE.test(cleanCaption('Bahannya tebal. Harganya Rp99 ribu saja. Cek keranjang kuning ya.')));
  const template = contentCaption({ ...brief, duration: '10', cadence: '-' } as Parameters<typeof contentCaption>[0],
    { id: 'x', persona: 'AFFILIATOR', name: product.name, knowledge: product.knowledge + ' Harga Rp99 ribu.', category: 'Fashion', target: '', shopId: '', weight: 1 } as never, 'diana|2026-12-18');
  assert.ok(!PRICE.test(template), template);
  assert.ok(!/Hai Diana/.test(template), template);
});

test('cover hook is a hookable question, unique per seed, safe-zone, no price', () => {
  assert.equal(shortProductName(product.name), "Jas Hujan Syar'i");
  const hooks = ['draft-1', 'draft-2', 'draft-3', 'draft-4'].map(seed =>
    coverHook({ seed, title: product.name, caption: 'Hai Diana, aku nemu jas hujan ini. Harganya segini.' }));
  for (const hook of hooks) {
    assert.match(hook, /[?!]$/, hook);
    assert.ok(!PRICE.test(hook) && !/Hai Diana/.test(hook), hook);
    assert.ok(hook.split(/\s+/).length <= COVER_MAX_WORDS, hook);
    const lines = coverLines(hook);
    assert.ok(lines.length <= COVER_MAX_LINES && lines.every(line => line.length <= COVER_MAX_LINE_CHARS), lines.join('|'));
  }
  assert.ok(new Set(hooks).size > 1, hooks.join(' | '));
  // A stored hook naming a price is regenerated, not composited as-is.
  const fixed = sanitizeCoverHook("Jas Hujan Syar'i kok cuma harga segini? Seriusan?", 'draft-9', product.name);
  assert.ok(!PRICE.test(fixed) && /[?!]$/.test(fixed), fixed);
});
