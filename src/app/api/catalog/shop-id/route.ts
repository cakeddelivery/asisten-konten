import { accountRequest, reply } from '@/lib/account-request';
import { productFromLink } from '@/lib/shop-link';

// "Simpan" on a product with a TikTok Shop / Tokopedia link but no ID: the server follows the link (its redirects,
// then the product page) and answers with the product ID it found and the page's title, so the owner can see
// which product it is before it is used for the yellow cart. Only HTTPS links on TikTok / Tokopedia are fetched.
export async function POST(request: Request) {
  const { rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => null) as { link?: unknown } | null;
  const link = typeof body?.link === 'string' ? body.link.trim().slice(0, 500) : '';
  if (!/^https:\/\//i.test(link)) return reply({ code: 'invalid_link' }, 400);
  const found = await productFromLink(link, fetch, { page: true }).catch(() => undefined);
  return found ? reply({ id: found.id, ...(found.title ? { title: found.title } : {}) }) : reply({ code: 'id_not_found' }, 404);
}
