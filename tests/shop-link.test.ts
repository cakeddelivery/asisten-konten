import assert from 'node:assert/strict';
import test from 'node:test';
import { productFromLink, productFromPage, productShopId, shopIdFromLink } from '../src/lib/shop-link';

const redirects = (map: Record<string, string>) => {
  const asked: string[] = [];
  const fetcher = (async (url: string) => {
    asked.push(url);
    const location = map[url];
    return new Response(null, { status: location ? 302 : 200, headers: location ? { location } : {} });
  }) as unknown as typeof fetch;
  return { fetcher, asked };
};

test('a product saved with only a share link gets its TikTok Shop ID from where the link leads', async () => {
  const { fetcher, asked } = redirects({
    'https://vt.tokopedia.com/t/ZSabc123/': 'https://www.tokopedia.com/safwah/mukena-rayon?extParam=1',
    'https://www.tokopedia.com/safwah/mukena-rayon?extParam=1': 'https://shop-id.tokopedia.com/view/product/1731234567890123456?region=ID',
  });
  assert.equal(await shopIdFromLink('https://vt.tokopedia.com/t/ZSabc123/', fetcher), '1731234567890123456');
  assert.equal(await shopIdFromLink('https://vt.tokopedia.com/t/ZSabc123/', fetcher), '1731234567890123456');
  assert.equal(asked.length, 2, 'a link is looked up once, then remembered');
  assert.equal(await productShopId({ shopId: '1729384756', target: 'https://vt.tokopedia.com/t/other/' }, fetcher), '1729384756', 'a typed ID wins');
  assert.equal(await productShopId({ shopId: '', target: 'https://shop.tiktok.com/view/product/1729999999999999999' }), '1729999999999999999', 'an ID in the link itself');
});

test('a link that leads nowhere, or to another site, gives no ID and is not followed off TikTok/Tokopedia', async () => {
  const { fetcher, asked } = redirects({ 'https://vt.tiktok.com/ZSnone/': 'https://example.com/landing' });
  assert.equal(await shopIdFromLink('https://vt.tiktok.com/ZSnone/', fetcher), '');
  assert.deepEqual(asked, ['https://vt.tiktok.com/ZSnone/']);
  assert.equal(await shopIdFromLink('https://evil.example/t/1/', fetcher), '', 'other hosts are never fetched');
  assert.equal(await shopIdFromLink('http://vt.tokopedia.com/t/x/', fetcher), '', 'https only');
  const failing = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  assert.equal(await shopIdFromLink('https://vt.tokopedia.com/t/down/', failing), '');
});

test('a shop page names its product: canonical address first, else the product id it names most often', () => {
  assert.deepEqual(productFromPage('<head><meta property="og:title" content="Mukena Safwah Rayon Premium"><link rel="canonical" href="https://shop-id.tokopedia.com/view/product/1731111111111111111"></head>'),
    { id: '1731111111111111111', title: 'Mukena Safwah Rayon Premium' });
  assert.deepEqual(productFromPage('<meta content="https:\\u002F\\u002Fwww.tiktok.com\\u002Fview\\u002Fproduct\\u002F1732222222222222222" property="og:url">')?.id, '1732222222222222222');
  const page = '{"product_id":"1733333333333333333"} {"productId":"1733333333333333333"} product_id=1733333333333333333 {"product_id":"1734444444444444444"}';
  assert.equal(productFromPage(page)?.id, '1733333333333333333', 'recommended products are named less often');
  assert.equal(productFromPage('<html>no product</html>'), undefined);
});

test('saving a product reads the page a share link opens; posting only trusts IDs in addresses', async () => {
  const html = '<meta property="og:title" content="Mukena"><script>{"product_id":"1735555555555555555"}</script>';
  const asked: string[] = [];
  const fetcher = (async (url: string) => {
    asked.push(url);
    if (url === 'https://vt.tokopedia.com/t/ZSpage/') return new Response(null, { status: 302, headers: { location: 'https://www.tokopedia.com/safwah/mukena' } });
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  }) as unknown as typeof fetch;
  assert.equal(await shopIdFromLink('https://vt.tokopedia.com/t/ZSpage/', fetcher), '', 'posting does not read pages');
  const found = await productFromLink('https://vt.tokopedia.com/t/ZSpage/', fetcher, { page: true });
  assert.equal(found?.id, '1735555555555555555');
  assert.equal(found?.title, 'Mukena');
  assert.equal(found?.url, 'https://www.tokopedia.com/safwah/mukena');
});
