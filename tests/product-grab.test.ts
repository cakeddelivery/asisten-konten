import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { GET as take, POST as answer } from '../src/app/api/connector/grab/route';
import { cleanDescription, cleanName, grabAnswer, grabAvailable, pageFromHtml, photoAllowed, priceOf, productFromGrab, readProduct, resetGrab } from '../src/lib/product-grab';
import { createProductGrab, largerPhoto, photoCandidates, shopLink } from '../connector/product-grab.mjs';

const ORIGIN = 'https://asko.example';
const jpeg = (size = 9000, seed = 1) => { const bytes = Buffer.alloc(size, seed); bytes[0] = 0xff; bytes[1] = 0xd8; bytes[2] = 0xff; return bytes; };
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-grab-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; resetGrab(); });
  const password = 'test-password-that-is-long-enough-1234';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: ORIGIN, ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: password });
  resetGrab();
  return 'Basic ' + Buffer.from('owner:' + password).toString('base64');
}

test('a product page is read from its structured data first', () => {
  const product = productFromGrab({
    url: 'https://www.tokopedia.com/tokoabc/kaos-polos-premium?extParam=src%3Dshare&t=1',
    jsonLd: [{ '@context': 'https://schema.org', '@graph': [{ '@type': 'BreadcrumbList' }, { '@type': 'Product', name: 'Kaos Polos Premium Cotton 30s',
      description: 'Bahan cotton combed 30s.<br>Adem dan tidak panas.\n\n\n\nUkuran: S, M, L, XL', image: ['https://images.tokopedia.net/img/cache/700/a.jpg'],
      offers: { '@type': 'Offer', price: '45000', priceCurrency: 'IDR' } }] }],
    meta: { 'og:title': 'Jual Kaos Polos - Jakarta Barat - Toko ABC | Tokopedia', 'og:description': 'Bahan cotton combed 30s.' },
    dom: { name: 'Kaos Polos Premium Cotton 30s', price: 'Rp45.000' },
  }, 'https://vt.tokopedia.com/t/ZSabc123/');
  assert.equal(product.name, 'Kaos Polos Premium Cotton 30s');
  assert.equal(product.description, 'Bahan cotton combed 30s.\nAdem dan tidak panas.\n\nUkuran: S, M, L, XL');
  assert.equal(product.price, 45000);
  assert.equal(product.url, 'https://www.tokopedia.com/tokoabc/kaos-polos-premium', 'the tracking part of the address is left out');
  assert.equal(product.shopId, '');
});

test('without structured data: what the page shows, then its share tags; the product ID from the page', () => {
  const product = productFromGrab({
    url: 'https://shop.tiktok.com/view/product/1729384756123456789?region=ID',
    meta: { 'og:title': 'Gamis Crinkle Layer - TikTok Shop', 'og:description': 'Gamis crinkle airflow, busui friendly.' },
    dom: { description: 'Gamis crinkle airflow, busui friendly.\nLayer asimetris.\nLD 110 cm.', price: 'Rp104.000 Rp150.000' },
  }, 'https://vt.tiktok.com/ZSxyz/');
  assert.equal(product.name, 'Gamis Crinkle Layer');
  assert.equal(product.description, 'Gamis crinkle airflow, busui friendly.\nLayer asimetris.\nLD 110 cm.', 'the longest description wins');
  assert.equal(product.price, 104000);
  assert.equal(product.shopId, '1729384756123456789');
});

test('names, prices and descriptions are cleaned the way an owner would', () => {
  assert.equal(cleanName('Jual Sepatu Running Pria - Kota Bandung - Sport Store | Tokopedia'), 'Sepatu Running Pria');
  assert.equal(cleanName('Serum Wajah &amp; Toner | TikTok Shop'), 'Serum Wajah & Toner');
  assert.equal(cleanName('Case HP - Anti Crack'), 'Case HP - Anti Crack', 'a dash in the name itself stays');
  assert.equal(priceOf('Rp 1.250.000'), 1250000);
  assert.equal(priceOf('25000.00'), 25000);
  assert.equal(priceOf(15000), 15000);
  assert.equal(priceOf('Gratis ongkir'), undefined);
  const long = Array.from({ length: 80 }, (_, i) => `Baris ke-${i} tentang produk ini.`).join('\n');
  const cut = cleanDescription(long);
  assert.ok(cut.length <= 1500 && cut.endsWith('ini.'), 'a long description ends at a whole line');
});

test('the HTML of a page gives the same facts (the server reads it when there is no connector)', () => {
  const html = `<html><head><meta property="og:title" content="Tas Ransel Laptop | Tokopedia"><meta property="og:image" content="https://images.tokopedia.net/img/cache/500-square/tas.jpg">
    <script type="application/ld+json">{"@type":"Product","name":"Tas Ransel Laptop 15 inch","description":"Muat laptop 15 inch.","offers":[{"price":189000}]}</script>
    <script type="application/ld+json">{broken</script></head><body><h1>Tas Ransel Laptop 15 inch</h1>"product_id":"1729000000000000001"</body></html>`;
  const page = pageFromHtml(html, 'https://www.tokopedia.com/toko/tas');
  const product = productFromGrab(page, 'https://www.tokopedia.com/toko/tas');
  assert.deepEqual([product.name, product.description, product.price, product.shopId], ['Tas Ransel Laptop 15 inch', 'Muat laptop 15 inch.', 189000, '1729000000000000001']);
});

test('Gemini may only copy the description: lines that are not on the page are dropped', () => {
  const page = 'Beranda Kategori\nMadu Hutan Asli 500 gr\nDeskripsi\nMadu hutan asli dari Sumbawa.\nTanpa campuran gula.\nUlasan pembeli: mantap';
  const copied = grabAnswer({ name: 'Madu Hutan Asli 500 gr', description: 'Madu hutan asli dari Sumbawa.\nTanpa campuran gula.\nMenyembuhkan segala penyakit.' }, page);
  assert.deepEqual(copied, { name: 'Madu Hutan Asli 500 gr', description: 'Madu hutan asli dari Sumbawa.\nTanpa campuran gula.' });
});

test('only shop links are opened and only the shops\' image servers are downloaded from', () => {
  assert.equal(shopLink('https://vt.tokopedia.com/t/ZSabc/'), true);
  assert.equal(shopLink('https://shop.tiktok.com/view/product/1729384756123456789'), true);
  assert.equal(shopLink('http://www.tokopedia.com/x'), false);
  assert.equal(shopLink('https://tokopedia.com.evil.example/x'), false);
  assert.equal(shopLink('https://127.0.0.1:8789/worker'), false);
  assert.equal(photoAllowed('https://images.tokopedia.net/img/a.jpg'), true);
  assert.equal(photoAllowed('https://p16-oec-sg.ibyteimg.com/tos/a~tplv-resize:800:800.webp'), true);
  assert.equal(photoAllowed('https://evil.example/a.jpg'), false);
  assert.equal(photoAllowed('https://images.tokopedia.net:8443/a.jpg'), false);
  const links = photoCandidates({
    jsonLd: [{ '@type': 'Product', image: 'https://images.tokopedia.net/img/cache/700/VqbcmM/2026/1/a.jpg' }],
    meta: { 'og:image': 'https://images.tokopedia.net/img/cache/500-square/VqbcmM/2026/1/a.jpg' },
    images: ['https://images.tokopedia.net/img/cache/100-square/VqbcmM/2026/1/b.jpg', 'https://evil.example/c.jpg', 'https://images.tokopedia.net/img/cache/100-square/VqbcmM/2026/1/a.jpg'],
  });
  assert.deepEqual(links, ['https://images.tokopedia.net/img/cache/700/VqbcmM/2026/1/a.jpg', 'https://images.tokopedia.net/img/cache/100-square/VqbcmM/2026/1/b.jpg'], 'one link per photo, shops only');
  assert.equal(largerPhoto('https://images.tokopedia.net/img/cache/100-square/VqbcmM/2026/1/b.jpg'), 'https://images.tokopedia.net/img/cache/700/VqbcmM/2026/1/b.jpg');
});

test('a link pasted in the dashboard is read by the connector and its photos come back', async t => {
  const auth = env(t);
  const opened: string[] = [];
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const request = new Request(input, { method: init.method ?? 'GET', headers: init.headers, body: init.body, signal: init.signal ?? undefined });
    return request.method === 'POST' ? answer(request) : take(request);
  };
  const grab = createProductGrab({ server: () => ORIGIN, auth: () => auth, window: () => 9333, fetchImpl: fetchImpl as typeof fetch,
    read: async (port: number, link: string) => { opened.push(`${port} ${link}`); return { ok: true, page: { url: 'https://www.tokopedia.com/toko/madu', jsonLd: [{ '@type': 'Product', name: 'Madu Hutan 500 gr', description: 'Madu hutan asli dari Sumbawa, tanpa campuran gula, panen 2026.' }], images: [] } }; },
    photos: async () => [jpeg(9000, 1), jpeg(9000, 2), Buffer.from('not an image').fill(7, 0, 0)] });
  grab.start();
  t.after(() => grab.stop());
  for (let i = 0; i < 50 && !grabAvailable(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(grabAvailable(), true);
  const result = await readProduct('https://vt.tokopedia.com/t/ZSmadu/', { fetcher: (async () => { throw new Error('the server must not read the page'); }) as unknown as typeof fetch });
  assert.equal(result.state, 'done');
  if (result.state !== 'done') return;
  assert.deepEqual(opened, ['9333 https://vt.tokopedia.com/t/ZSmadu/']);
  assert.equal(result.source, 'connector');
  assert.equal(result.product.name, 'Madu Hutan 500 gr');
  assert.equal(result.photos.length, 2, 'what is not a photo is left out');
});

test('without a connector the server reads the page itself, and only the shop\'s photos', async t => {
  env(t);
  const asked: string[] = [];
  const fetcher = async (input: string) => {
    asked.push(input);
    if (input === 'https://vt.tokopedia.com/t/ZSx/') return new Response(null, { status: 302, headers: { location: 'https://www.tokopedia.com/toko/kopi?extParam=1' } });
    if (input.startsWith('https://www.tokopedia.com/toko/kopi')) return new Response(`<meta property="og:title" content="Jual Kopi Arabika Gayo 250 gr - Aceh - Toko Kopi | Tokopedia">
      <meta property="og:description" content="Kopi arabika gayo, roasting medium, biji utuh."><meta property="og:image" content="https://images.tokopedia.net/img/cache/700/kopi.jpg">
      <script type="application/ld+json">{"@type":"Product","image":["https://images.tokopedia.net/img/cache/700/kopi.jpg","https://evil.example/x.jpg"]}</script>`, { headers: { 'content-type': 'text/html' } });
    if (input === 'https://images.tokopedia.net/img/cache/700/kopi.jpg') return new Response(new Uint8Array(jpeg()));
    throw new Error('unexpected ' + input);
  };
  const result = await readProduct('https://vt.tokopedia.com/t/ZSx/', { fetcher: fetcher as unknown as typeof fetch });
  assert.equal(result.state, 'done');
  if (result.state !== 'done') return;
  assert.equal(result.source, 'server');
  assert.equal(result.connector, 'no_connector');
  assert.equal(result.product.name, 'Kopi Arabika Gayo 250 gr');
  assert.equal(result.product.description, 'Kopi arabika gayo, roasting medium, biji utuh.');
  assert.equal(result.photos.length, 1);
  assert.ok(!asked.some(link => link.includes('evil.example')));
});

test('a page that cannot be read says why', async t => {
  env(t);
  const result = await readProduct('https://vt.tokopedia.com/t/ZSgone/', { fetcher: (async () => new Response('blocked', { status: 403 })) as unknown as typeof fetch });
  assert.deepEqual(result, { state: 'failed', code: 'no_connector' });
});
