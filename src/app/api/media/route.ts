import { ensureProductLook } from '@/lib/product-look';
import { accountRequest, geminiFailure, reply } from '@/lib/account-request';
import { settingPrompt } from '@/lib/ai-prompts';
import { browserMode, geminiConnected, geminiText, spaceOf } from '@/lib/gemini';
import { MAX_BACKGROUNDS, MAX_PRODUCT_PHOTOS, addMedia, backgrounds, deleteMedia, productCovers, productPhotos, updateBackground } from '@/lib/media';
import { openProfileOf } from '@/lib/workspace-store';

const errors = { image: 'Foto harus PNG, JPG, atau WebP dan paling besar 3 MB.', product: 'Produk tidak dikenal.', limit: '' } as const;

// Photos on the server. GET ?product=ID: that product's photos (max 15). GET ?covers=1: the first photo of every
// product. GET ?kind=background: the open profile's content backgrounds. POST adds one, PATCH changes a
// background (look, name, active), DELETE ?id= removes one.
export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const space = spaceOf(account), url = new URL(request.url);
  if (url.searchParams.get('covers') === '1') return reply({ covers: productCovers(space) });
  const product = url.searchParams.get('product');
  if (product) return reply({ photos: productPhotos(space, product), max: MAX_PRODUCT_PHOTOS });
  return reply({ backgrounds: backgrounds(space, openProfileOf(account)), max: MAX_BACKGROUNDS, gemini: geminiConnected(space), browser: browserMode(space) });
}

export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
  const text = (key: string, max: number) => typeof body?.[key] === 'string' ? (body[key] as string).trim().slice(0, max) : '';
  const kind = body?.kind === 'background' ? 'background' : 'product';
  const space = spaceOf(account), profile = openProfileOf(account);
  const rawImage = typeof body?.image === 'string' ? body.image : '';
  if (rawImage.length > Math.ceil(3_000_000 * 1.4) + 64) return reply({ code: 'image', message: errors.image }, 422);
  const image = Buffer.from(rawImage.replace(/^data:[^,]*,/, ''), 'base64');
  let look = text('look', 500);
  // Gemini reads the place from a background photo (a free key is enough: this is a text model).
  if (kind === 'background' && look.length < 20 && geminiConnected(space) && !browserMode(space) && image.length) {
    try { look = (await geminiText(space, { prompt: settingPrompt, images: [{ mimeType: 'image/jpeg', data: image }], temperature: 0.2 })).text; }
    catch (error) { return geminiFailure(error); }
  }
  const saved = addMedia(space, { kind, profile, target: text('product', 40), name: text('name', 80), look, image });
  if ('error' in saved) {
    const message = saved.error === 'limit' ? (kind === 'product' ? `Maksimal ${MAX_PRODUCT_PHOTOS} foto per produk.` : `Maksimal ${MAX_BACKGROUNDS} background per profil.`) : errors[saved.error!];
    return reply({ code: saved.error, message }, 422);
  }
  // The first photo of a product is read once by Gemini (in the background) so the videos show this product.
  if (kind === 'product') void ensureProductLook(text('product', 40), space).catch(() => '');
  return reply(kind === 'product' ? { id: saved.id, photos: productPhotos(space, text('product', 40)) } : { id: saved.id, backgrounds: backgrounds(space, profile) });
}

export async function PATCH(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
  if (typeof body?.id !== 'string') return reply({ code: 'id' }, 400);
  const space = spaceOf(account);
  const ok = updateBackground(space, body.id, { look: typeof body.look === 'string' ? body.look : undefined, name: typeof body.name === 'string' ? body.name : undefined,
    active: typeof body.active === 'boolean' ? body.active : undefined });
  return ok ? reply({ backgrounds: backgrounds(space, openProfileOf(account)) }) : reply({ code: 'not_found' }, 404);
}

export async function DELETE(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  return deleteMedia(spaceOf(account), id) ? reply({ ok: true }) : reply({ code: 'not_found' }, 404);
}
