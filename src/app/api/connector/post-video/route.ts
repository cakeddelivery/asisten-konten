import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { browserPostVideo } from '@/lib/tiktok-direct-queue';

// The finished video of a post the connector has claimed (action claim_post), for it to upload in TikTok Studio.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return Response.json({ code: 'invalid_job' }, { status: 400, headers: privateHeaders });
  const video = browserPostVideo(id, request.headers.get('x-asko-lease'));
  if (!video) return Response.json({ code: 'not_found' }, { status: 404, headers: privateHeaders });
  return new Response(new Uint8Array(video), { headers: { ...privateHeaders, 'content-type': 'video/mp4', 'content-length': String(video.length) } });
}
