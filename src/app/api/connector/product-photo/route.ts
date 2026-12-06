import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { getConnectorJob } from '@/lib/connector-jobs';
import { productionConfigForDraft } from '@/lib/connector-deliver';
import { coverPhoto } from '@/lib/product-look';

// The product photo of a render the connector has claimed: the first photo of the draft's product in Menu Produk.
// The connector gives it to Flow as the second reference image, so the video shows that very product.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return Response.json({ code: 'invalid_job' }, { status: 400, headers: privateHeaders });
  const job = getConnectorJob(id);
  if (!job || (job.state !== 'claimed' && job.state !== 'running')) return Response.json({ code: 'not_found' }, { status: 404, headers: privateHeaders });
  const photo = coverPhoto(productionConfigForDraft(job.draftId)?.draft.product?.id);
  if (!photo) return Response.json({ code: 'no_photo' }, { status: 404, headers: privateHeaders });
  return new Response(new Uint8Array(photo.bytes), { headers: { ...privateHeaders, 'content-type': photo.mime, 'content-length': String(photo.bytes.length) } });
}
