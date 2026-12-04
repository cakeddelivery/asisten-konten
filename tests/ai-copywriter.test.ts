import assert from 'node:assert/strict';
import test from 'node:test';
import { aiCaption, aiVideoDirection } from '../src/lib/ai-copywriter';

const brief = { title: 'Mukena Rayon', goal: 'Kenalkan produk', audience: 'Ibu muda', persona: 'Kak Rani', cta: 'Cek keranjang kuning' };
const product = { name: 'Mukena Rayon', knowledge: 'Mukena rayon adem, tidak menerawang, ada tas.' };

test('an answer wrapped in a code fence or preceded by text (e.g. NVIDIA models) is still used', async () => {
  const fenced = 'Berikut captionnya:\n```json\n{"hook":"Sholat jadi lebih adem!","body":"Mukena rayon ini tidak menerawang dan ringan.","cta":"Cek keranjang kuning ya","hashtags":["mukena","#fyp","mukenarayon"]}\n```';
  const caption = await aiCaption(brief, product, async () => fenced);
  assert.ok(caption?.startsWith('Sholat jadi lebih adem!'));
  assert.ok(caption?.includes('#mukena #mukenarayon'));
  assert.ok(!caption?.includes('#fyp'));
  const direction = await aiVideoDirection(brief, product, async () => 'Ok. {"lines":["Adem banget dipakai","Tidak menerawang sama sekali","Kamu pilih warna apa?","Cek keranjang kuning ya"],"product_notes":"Rayon adem, tidak menerawang."}');
  assert.equal(direction?.lines.length, 4);
  assert.equal(await aiCaption(brief, product, async () => 'maaf, tidak bisa'), undefined);
});
