import assert from 'node:assert/strict';
import test from 'node:test';
import { productShopId, shopIdFromLink } from '../src/lib/shop-link';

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
