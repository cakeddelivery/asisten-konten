// WHAT THE PRODUCT LOOKS LIKE, read from its cover photo (Menu Produk) by Gemini, once per photo. Flow only gets the
// presenter's reference picture, not the product photo, so without these words it invents the product (a dress in
// the presenter's own colours). The look is kept with the photo (lib/media) and sent with every render brief.
import { ADMIN_SPACE, browserMode, geminiConnected, geminiText } from './gemini';
import { mediaImage, productCover, setProductLook } from './media';
import { cleanLook } from './ai-prompts';

export const PRODUCT_LOOK_PROMPT = [
  'You describe a product photo for an AI video model that must show this exact product.',
  'Describe ONLY the product being sold (the garment, item, food or package), never the person, face, pose or background.',
  'For clothing: type and cut, length, sleeves, neckline, layers, the main colour and any other colours with precise names,',
  'pattern, print, lace or embroidery and where it is, buttons or trims, and how the fabric looks (matte, shiny, sheer, flowing).',
  'For other products: shape, size feeling, colours, material, finish, label colours (never invent readable text).',
  'One or two plain English sentences, at most 350 characters, no brand names, no prices, no opinions.',
].join(' ');

const pending = new Map<string, Promise<string>>();
// A photo Gemini could not read is tried again after ten minutes, not on every poll of the connector.
const failedAt = new Map<string, number>();

// The written look of the product's cover photo. Made with Gemini when it is missing and Gemini can be used from
// this server; '' when there is no photo or it cannot be made now (the video is then made without it).
export async function ensureProductLook(productId: string | undefined, space = ADMIN_SPACE, timeoutMs = 25_000): Promise<string> {
  if (!productId) return '';
  const cover = (() => { try { return productCover(space, productId); } catch { return undefined; } })();
  if (!cover) return '';
  if (cover.look.length >= 20) return cover.look;
  if (!geminiConnected(space) || browserMode(space)) return '';
  const key = `${space}:${cover.id}`;
  if (Date.now() - (failedAt.get(key) ?? 0) < 10 * 60_000) return '';
  const work = pending.get(key) ?? (async () => {
    const image = mediaImage(space, cover.id);
    if (!image || 'unreadable' in image) return '';
    const answer = await geminiText(space, { prompt: PRODUCT_LOOK_PROMPT, images: [{ mimeType: image.mime, data: image.bytes }], temperature: 0.2 });
    const look = cleanLook(answer.text).slice(0, 400);
    if (look.length < 20) throw new Error('empty');
    setProductLook(space, cover.id, look);
    return look;
  })().catch(() => { failedAt.set(key, Date.now()); return ''; }).finally(() => pending.delete(key));
  pending.set(key, work);
  return Promise.race([work, new Promise<string>(resolve => setTimeout(() => resolve(''), timeoutMs))]);
}

// The look already kept for the product's cover photo (no Gemini call).
export function productLook(productId: string | undefined, space = ADMIN_SPACE) {
  if (!productId) return '';
  try { const cover = productCover(space, productId); return cover && cover.look.length >= 20 ? cover.look : ''; } catch { return ''; }
}

// The product's cover photo (its first photo in Menu Produk), used as the TikTok cover of its videos.
export function coverPhoto(productId: string | undefined, space = ADMIN_SPACE) {
  if (!productId) return undefined;
  try { const cover = productCover(space, productId); const image = cover ? mediaImage(space, cover.id) : undefined; return image && !('unreadable' in image) ? image : undefined; } catch { return undefined; }
}
export function hasProductPhoto(productId: string | undefined, space = ADMIN_SPACE) {
  if (!productId) return false;
  try { return !!productCover(space, productId); } catch { return false; }
}
