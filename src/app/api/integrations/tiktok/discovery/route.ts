import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { indonesiaTikTokTrends } from '@/lib/tiktok-discovery';

export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  try {
    return Response.json(await indonesiaTikTokTrends(), {headers: privateHeaders});
  } catch {
    return Response.json({code: 'discovery_unavailable'}, {status: 503, headers: privateHeaders});
  }
}
