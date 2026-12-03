import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { TikTokShopError, listShopConnections, showcaseProducts } from '@/lib/tiktok-shop';

// Products in a connected creator's showcase that can carry the yellow cart.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const params = new URL(request.url).searchParams;
  const creator = params.get('creator') ?? listShopConnections()[0]?.openId ?? '';
  if (!listShopConnections().some(item => item.openId === creator)) return Response.json({ code: 'not_connected', products: [] }, { status: 404, headers: privateHeaders });
  try {
    const page = await showcaseProducts(creator, params.get('page') ?? undefined);
    return Response.json(page, { headers: privateHeaders });
  } catch (error) {
    return Response.json({ code: error instanceof TikTokShopError ? error.code : 'failed', products: [] }, { status: 502, headers: privateHeaders });
  }
}
