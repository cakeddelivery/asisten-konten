import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { finishGrab, takeGrab, type GrabPage } from '@/lib/product-grab';

// "Tambah dari link" through a connector (see product-grab.ts).
// GET   waits up to 25 s for the next product link to read: { request: { id, link } } or { request: null }.
// POST  { id, ok, page, photos: base64[] } or { id, ok: false, code }  what the connector read.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  return Response.json({ request: await takeGrab(25_000, request.signal) ?? null }, { headers: privateHeaders });
}

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const body = await request.json().catch(() => null) as { id?: unknown; ok?: unknown; code?: unknown; page?: unknown; photos?: unknown } | null;
  if (typeof body?.id !== 'string') return Response.json({ code: 'invalid_answer' }, { status: 400, headers: privateHeaders });
  const ok = body.ok === true && body.page && typeof body.page === 'object'
    ? finishGrab(body.id, { ok: true, page: body.page as GrabPage,
      photos: (Array.isArray(body.photos) ? body.photos : []).filter((photo): photo is string => typeof photo === 'string' && photo.length < 4_200_000).slice(0, 12).map(photo => Buffer.from(photo, 'base64')) })
    : finishGrab(body.id, { ok: false, code: typeof body.code === 'string' ? body.code.slice(0, 40) : 'failed' });
  return Response.json({ ok }, { headers: privateHeaders });
}
