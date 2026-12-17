import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { getConnectorJob, verifyConnectorLease } from '@/lib/connector-jobs';
import { backgroundPhotoForDraft, characterPhotoForDraft, productionConfigForDraft } from '@/lib/connector-deliver';
import { coverPhoto } from '@/lib/product-look';
import { storyboardFirstFrame, storyboardSceneLeaseOk } from '@/lib/storyboard-store';
import { productionConfigForDraft as draftConfig } from '@/lib/connector-deliver';

// The product photo of a render the connector has claimed: the first photo of the draft's product in Menu Produk.
// The connector gives it to Flow as a reference image, so the video shows that very product.
// With `kind=background`: the photo of the active background (Background konten) of the draft's business profile,
// given to Flow as the reference of the place, so every video is filmed in the same place whatever the product.
// With `kind=character`: the photo of the active character (Karakter), Flow's reference of the presenter's face.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return Response.json({ code: 'invalid_job' }, { status: 400, headers: privateHeaders });
  // Storyboard scene still: the connector claimed the scene and fetches the
  // real product photo as Flow's reference for that still.
  if (new URL(request.url).searchParams.get('kind') === 'storyboard') {
    const draftId = storyboardSceneLeaseOk(id, request.headers.get('x-asko-lease'));
    if (!draftId) return Response.json({ code: 'lease_lost' }, { status: 409, headers: privateHeaders });
    const photo = coverPhoto(draftConfig(draftId)?.draft.product?.id);
    if (!photo) return Response.json({ code: 'no_photo' }, { status: 404, headers: privateHeaders });
    return new Response(new Uint8Array(photo.bytes), { headers: { ...privateHeaders, 'content-type': photo.mime, 'content-length': String(photo.bytes.length) } });
  }
  const job = getConnectorJob(id);
  if (!job || (job.state !== 'claimed' && job.state !== 'running')) return Response.json({ code: 'not_found' }, { status: 404, headers: privateHeaders });
  if (!verifyConnectorLease(id, request.headers.get('x-asko-lease'))) return Response.json({ code: 'lease_lost' }, { status: 409, headers: privateHeaders });
  const kind = new URL(request.url).searchParams.get('kind');
  const photo = kind === 'first-frame' ? storyboardFirstFrame(job.draftId)
    : kind === 'background' ? backgroundPhotoForDraft(job.draftId) : kind === 'character' ? characterPhotoForDraft(job.draftId)
    : coverPhoto(productionConfigForDraft(job.draftId)?.draft.product?.id);
  if (!photo) return Response.json({ code: 'no_photo' }, { status: 404, headers: privateHeaders });
  return new Response(new Uint8Array(photo.bytes), { headers: { ...privateHeaders, 'content-type': photo.mime, 'content-length': String(photo.bytes.length) } });
}
