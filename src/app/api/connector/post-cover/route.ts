import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { browserPostDraftId } from '@/lib/tiktok-direct-queue';
import { browserPostPlan } from '@/lib/production-scheduler';
import { coverPhoto } from '@/lib/product-look';

// The cover of a post the connector has claimed (action claim_post): the first photo, in Menu Produk, of the product
// tagged in the video's yellow cart (or of the draft's product). TikTok Studio gets it as the video's cover.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return Response.json({ code: 'invalid_job' }, { status: 400, headers: privateHeaders });
  const draftId = browserPostDraftId(id, request.headers.get('x-asko-lease'));
  if (!draftId) return Response.json({ code: 'not_found' }, { status: 404, headers: privateHeaders });
  const plan = await browserPostPlan(draftId);
  const photo = coverPhoto(plan.coverProductId);
  if (!photo) return Response.json({ code: 'no_cover' }, { status: 404, headers: privateHeaders });
  return new Response(new Uint8Array(photo.bytes), { headers: { ...privateHeaders, 'content-type': photo.mime, 'content-length': String(photo.bytes.length) } });
}
