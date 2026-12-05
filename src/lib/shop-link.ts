import { shopIdFrom } from './catalog';

// A product saved with only a share link (vt.tokopedia.com/t/…, vt.tiktok.com/…) has no TikTok Shop product ID in
// its text: the ID is in the page the link redirects to. The redirects are followed (never the page itself is read)
// until a URL with the ID appears. Remembered per link, so a link is looked up once per server run.
const SHORT_HOSTS = /^(?:vt\.tokopedia\.com|vt\.tiktok\.com|vm\.tiktok\.com|s\.tiktok\.com|tokopedia\.link|shop\.tiktok\.com|www\.tiktok\.com|www\.tokopedia\.com|tk\.tokopedia\.com)$/i;
const known = new Map<string, string>();

export async function shopIdFromLink(target: string, fetcher: typeof fetch = fetch): Promise<string> {
  const direct = shopIdFrom(target);
  if (direct) return direct;
  let url: URL;
  try { url = new URL(target.trim()); } catch { return ''; }
  if (url.protocol !== 'https:' || !SHORT_HOSTS.test(url.hostname)) return '';
  const cached = known.get(url.href);
  if (cached !== undefined) return cached;
  let found = '';
  let next: URL | undefined = url;
  for (let hop = 0; hop < 5 && next; hop++) {
    const response = await fetcher(next.href, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36' } }).catch(() => undefined);
    const location = response?.headers.get('location');
    await response?.body?.cancel().catch(() => {});
    if (!location) break;
    let moved: URL;
    try { moved = new URL(location, next); } catch { break; }
    found = shopIdFrom(decodeURIComponent(moved.href));
    if (found) break;
    next = moved.protocol === 'https:' && SHORT_HOSTS.test(moved.hostname) ? moved : undefined;
  }
  // A lookup that failed (network) is not remembered, so it is tried again at the next post.
  if (found) known.set(url.href, found);
  return found;
}

// The product ID of a draft's product: typed in, in its link, or behind its share link.
export async function productShopId(product: { shopId?: string; target?: string } | undefined, fetcher?: typeof fetch) {
  if (!product) return '';
  return shopIdFrom(product.shopId ?? '') || (product.target ? await shopIdFromLink(product.target, fetcher) : '');
}
