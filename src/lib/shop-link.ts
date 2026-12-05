import { shopIdFrom } from './catalog';

// A product saved with only a share link (vt.tokopedia.com/t/…, vt.tiktok.com/…) has no TikTok Shop product ID in
// its text: the ID is in the page the link redirects to. The redirects are followed until a URL with the ID appears.
// Only HTTPS links on TikTok / Tokopedia hosts are ever fetched. Remembered per link, so a link is looked up once.
const SHOP_HOSTS = /(^|\.)(tokopedia\.com|tokopedia\.link|tiktok\.com|tiktokglobalshop\.com|tiktokshop\.com)$/i;
const known = new Map<string, string>();
const AGENT = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36';
const PAGE_BYTES = 2_000_000;

export type LinkProduct = { id: string; title?: string; url?: string };

async function readPage(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.byteLength;
    if (size > PAGE_BYTES) { await reader.cancel().catch(() => {}); break; }
  }
  return Buffer.concat(parts).toString('utf8');
}

const unescape = (text: string) => text.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
// The product a shop page is about: its canonical address first, then the product id the page names most often
// (recommended products are named too, but less often than the product itself).
export function productFromPage(html: string): LinkProduct | undefined {
  const text = unescape(html);
  const meta = (name: string) => new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i').exec(text)?.[1]
    ?? new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name}["']`, 'i').exec(text)?.[1];
  const canonical = /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i.exec(text)?.[1];
  const title = meta('og:title')?.trim().slice(0, 160);
  const direct = shopIdFrom(canonical ?? '') || shopIdFrom(meta('og:url') ?? '') || shopIdFrom(meta('al:android:url') ?? '');
  if (direct) return { id: direct, title };
  const counts = new Map<string, number>();
  for (const match of text.matchAll(/(?:"product_?id"\s*:\s*"?|product_?id=|\/product\/)(17\d{15,20})/gi)) counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  return best ? { id: best[0], title } : undefined;
}

// `page`: when the redirects end on a shop page without the ID in its address, read that page too (used when the
// owner saves a product and sees what was found; posting only trusts IDs in addresses).
export async function productFromLink(target: string, fetcher: typeof fetch = fetch, options: { page?: boolean } = {}): Promise<LinkProduct | undefined> {
  const direct = shopIdFrom(target);
  if (direct) return { id: direct };
  let url: URL;
  try { url = new URL(target.trim()); } catch { return undefined; }
  if (url.protocol !== 'https:' || !SHOP_HOSTS.test(url.hostname)) return undefined;
  const cached = known.get(url.href);
  if (cached) return { id: cached };
  let found: LinkProduct | undefined;
  let next: URL | undefined = url;
  for (let hop = 0; hop < 6 && next; hop++) {
    const response = await fetcher(next.href, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: { 'user-agent': AGENT, 'accept-language': 'id-ID,id;q=0.9' } }).catch(() => undefined);
    if (!response) break;
    const location = response.headers.get('location');
    if (!location) {
      if (options.page && response.ok && /html/i.test(response.headers.get('content-type') ?? 'text/html')) {
        const page = productFromPage(await readPage(response).catch(() => ''));
        if (page) found = { ...page, url: next.href };
      } else await response.body?.cancel().catch(() => {});
      break;
    }
    await response.body?.cancel().catch(() => {});
    let moved: URL;
    try { moved = new URL(location, next); } catch { break; }
    const id = shopIdFrom(decodeURIComponent(moved.href));
    if (id) { found = { id, url: moved.href }; break; }
    next = moved.protocol === 'https:' && SHOP_HOSTS.test(moved.hostname) ? moved : undefined;
  }
  // A lookup that failed (network) is not remembered, so it is tried again at the next post.
  if (found) known.set(url.href, found.id);
  return found;
}

export async function shopIdFromLink(target: string, fetcher: typeof fetch = fetch): Promise<string> {
  return (await productFromLink(target, fetcher))?.id ?? '';
}

// The product ID of a draft's product: typed in, in its link, or behind its share link.
export async function productShopId(product: { shopId?: string; target?: string } | undefined, fetcher?: typeof fetch) {
  if (!product) return '';
  return shopIdFrom(product.shopId ?? '') || (product.target ? await shopIdFromLink(product.target, fetcher) : '');
}
