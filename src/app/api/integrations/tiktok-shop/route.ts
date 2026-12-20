import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { TTS_POST_SCOPE, listShopConnections, removeShopConnection, tiktokShopConfig, tiktokShopMissing } from '@/lib/tiktok-shop';

// TikTok Shop connections (creators that authorized Asiko for shoppable videos). Owner / super admin only.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const connections = listShopConnections().map(item => ({ openId: item.openId, username: item.username, userType: item.userType,
    canPost: item.scopes.includes(TTS_POST_SCOPE), expired: item.refreshUntil <= Date.now() }));
  return Response.json({ configured: !!tiktokShopConfig(), missing: tiktokShopMissing(), connections }, { headers: privateHeaders });
}

export async function DELETE(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return new Response(null, { status: 403, headers: privateHeaders });
  const openId = new URL(request.url).searchParams.get('openId') ?? '';
  return Response.json({ ok: removeShopConnection(openId) }, { headers: privateHeaders });
}
