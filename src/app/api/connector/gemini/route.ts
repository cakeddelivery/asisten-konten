import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { finishRelayRequest, takeRelayRequest } from '@/lib/gemini-relay';

// Gemini through a connector (see gemini-relay.ts).
// GET   waits up to 25 s for the next Gemini call to send to Google: { request } or { request: null }.
// POST  { id, status, contentType, body }  Google's answer to that call.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  return Response.json({ request: await takeRelayRequest(25_000, request.signal) ?? null }, { headers: privateHeaders });
}

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const body = await request.json().catch(() => null) as { id?: unknown; status?: unknown; contentType?: unknown; body?: unknown } | null;
  if (typeof body?.id !== 'string' || typeof body.status !== 'number' || typeof body.body !== 'string') return Response.json({ code: 'invalid_answer' }, { status: 400, headers: privateHeaders });
  const ok = finishRelayRequest(body.id, { status: Math.trunc(body.status), contentType: typeof body.contentType === 'string' ? body.contentType.slice(0, 100) : undefined, body: body.body });
  return Response.json({ ok }, { headers: privateHeaders });
}
