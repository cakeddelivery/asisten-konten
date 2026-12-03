import assert from 'node:assert/strict';
import test from 'node:test';
import { aiVideoDirection } from '../src/lib/ai-copywriter';

test('spoken lines never name a price, even when the model writes one', async () => {
  const brief = { title: 'Gamis Crinkle Layer', persona: 'SELLER', goal: 'Gamis adem untuk kondangan', audience: 'Ibu muda', tone: 'Akrab', duration: '15', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } as Parameters<typeof aiVideoDirection>[0];
  const write = async () => JSON.stringify({ lines: ['Iya bun, ini gamis terbaru kita.', 'Bahannya crinkle, adem dipakai.', 'Sekarang cuma Rp104 ribu!', 'Lagi diskon 20%, buruan.', 'Cocok buat kondangan.', 'Cek keranjang kuning ya bun.'],
    product_notes: 'Gamis crinkle air flow, layer asimetris, busui friendly.' });
  const direction = await aiVideoDirection(brief, undefined, write);
  assert.ok(direction);
  assert.deepEqual(direction.lines, ['Iya bun, ini gamis terbaru kita.', 'Bahannya crinkle, adem dipakai.', 'Cocok buat kondangan.', 'Cek keranjang kuning ya bun.']);
});
