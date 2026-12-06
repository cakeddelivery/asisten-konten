import assert from 'node:assert/strict';
import test from 'node:test';
import { briefFromProduct } from '../src/lib/brief-autofill';

test('picking a product fills the topic, benefit and audience from what the owner wrote', () => {
  const gamis = briefFromProduct({ persona: 'AFFILIATOR', category: 'Fashion', name: 'Syafa dress by hafsha fashion gamis busui friendly gamis syari bahan kain silky', knowledge: 'Gamis busui friendly, bahan silky, ada 4 pilihan warna, size M sampai XL.' });
  assert.equal(gamis.title, 'Syafa dress by hafsha fashion gamis busui friendly gamis syari bahan kain silky');
  assert.match(gamis.goal, /Ada 4 pilihan warna\. Size M sampai XL\. Busui friendly, praktis\./);
  assert.equal(gamis.audience, 'Ibu menyusui muslimah');

  const plain = briefFromProduct({ persona: 'SELLER', category: 'Rumah Tangga', name: 'Tumbler Kopi', knowledge: 'Tumbler 500 ml untuk kopi panas. Tutup rapat.' });
  assert.equal(plain.goal, 'Tumbler 500 ml untuk kopi panas.');
  assert.equal(plain.audience, 'Pembeli online yang mencari tumbler kopi');

  const food = briefFromProduct({ persona: 'UMKM_OFFLINE', category: 'Kuliner', name: 'Bakso Urat', knowledge: 'Bakso urat kuah kaldu sapi.', food: { location: 'Jember' } });
  assert.equal(food.audience, 'Pecinta kuliner di sekitar Jember');
  for (const value of [gamis, plain, food]) assert.ok(value.title.length <= 100 && value.goal.length <= 200 && value.audience.length <= 200);
});
