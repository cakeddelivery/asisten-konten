import { accountRequest, reply } from '@/lib/account-request';
import { browserMode, geminiConnected, geminiText, spaceOf } from '@/lib/gemini';
import { imageType } from '@/lib/characters';
import { addMedia, productPhotos } from '@/lib/media';
import { ensureProductLook } from '@/lib/product-look';
import { openProfileOf } from '@/lib/workspace-store';
import { productFromLink } from '@/lib/shop-link';
import { keepGrab, keptGrab, readProduct, settleGrab, shopLink } from '@/lib/product-grab';

// "Tambah dari link" (see product-grab.ts). Reading a page can take a minute, so it runs in the background:
// POST { link }                         starts reading: { grab }.
// GET  ?grab=ID                         { state: 'reading' } | { state: 'failed', code } | { state: 'done', name, description, price?, shopId, url, photos, source }.
// GET  ?grab=ID&photo=N                 one of the photos found, for the owner to look at.
// PUT  { grab, product, photos: [N…] }  adds the chosen photos to the saved product.
export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => null) as { link?: unknown } | null;
  // The link may come with the app's share text around it ("Lihat produk ini … https://vt.tokopedia.com/t/…").
  const link = typeof body?.link === 'string' ? (/https:\/\/\S+/i.exec(body.link)?.[0] ?? '').replace(/[),.]+$/, '').slice(0, 500) : '';
  if (!shopLink(link)) return reply({ code: 'not_shop_link' }, 400);
  const space = spaceOf(account);
  const grab = keepGrab(space);
  const gemini = geminiConnected(space) && !browserMode(space)
    ? async (prompt: string) => (await geminiText(space, { prompt, json: true, temperature: 0.1 })).text : undefined;
  void readProduct(link, { gemini, lookupId: async target => (await productFromLink(target))?.id ?? '' })
    .then(result => settleGrab(grab, result), () => settleGrab(grab, { state: 'failed', code: 'not_read' }));
  return reply({ grab });
}

export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const url = new URL(request.url);
  const kept = keptGrab(spaceOf(account), url.searchParams.get('grab') ?? '');
  if (!kept) return reply({ code: 'expired' }, 404);
  if (url.searchParams.has('photo')) {
    const photo = kept.state === 'done' ? kept.photos[Number(url.searchParams.get('photo'))] : undefined;
    if (!photo) return reply({ code: 'not_found' }, 404);
    return new Response(new Uint8Array(photo), { headers: { 'content-type': imageType(photo) ?? 'application/octet-stream', 'cache-control': 'private, max-age=1800' } });
  }
  if (kept.state !== 'done') return reply(kept.state === 'failed' ? { state: 'failed', code: kept.code } : { state: 'reading' });
  return reply({ state: 'done', ...kept.product, photos: kept.photos.length, source: kept.source, ...(kept.connector ? { connector: kept.connector } : {}) });
}

export async function PUT(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => null) as { grab?: unknown; product?: unknown; photos?: unknown } | null;
  const space = spaceOf(account);
  const kept = keptGrab(space, typeof body?.grab === 'string' ? body.grab : '');
  const product = typeof body?.product === 'string' ? body.product : '';
  if (kept?.state !== 'done') return reply({ code: 'expired' }, 410);
  const chosen = [...new Set((Array.isArray(body?.photos) ? body.photos : []).filter((n): n is number => Number.isInteger(n) && n >= 0 && n < kept.photos.length))];
  let added = 0, limit = false;
  for (const index of chosen) {
    const saved = addMedia(space, { kind: 'product', profile: openProfileOf(account), target: product, name: `Foto ${index + 1} dari tautan`, image: kept.photos[index] });
    if ('error' in saved) { if (saved.error === 'limit') { limit = true; break; } if (saved.error === 'product') return reply({ code: 'product' }, 400); continue; }
    added++;
  }
  // The first photo is read once by Gemini (in the background) so the videos show this product.
  if (added) void ensureProductLook(product, space).catch(() => '');
  return reply({ added, limit, photos: productPhotos(space, product) });
}
