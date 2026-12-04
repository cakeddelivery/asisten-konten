import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { pushFrame, validMachine, waitForViewer } from '@/lib/remote-screen';

// The connector's side of "Layar connector" (see remote-screen.ts).
// GET ?machine=  waits until somebody opens the screen page (at most 25 s).
// POST {machine, image, width, height, tabs, tabId, busy, controlling, note}  one picture; answers with the input to apply.
const MAX_IMAGE = 1_500_000;

export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const machine = new URL(request.url).searchParams.get('machine');
  if (!validMachine(machine)) return Response.json({ code: 'invalid_machine' }, { status: 400, headers: privateHeaders });
  return Response.json(await waitForViewer(machine, 25_000, request.signal), { headers: privateHeaders });
}

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_IMAGE * 1.5) return Response.json({ code: 'too_large' }, { status: 413, headers: privateHeaders });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !validMachine(body.machine)) return Response.json({ code: 'invalid_machine' }, { status: 400, headers: privateHeaders });
  const image = typeof body.image === 'string' && body.image.length <= MAX_IMAGE * 1.4 && /^[A-Za-z0-9+/=]+$/.test(body.image) ? body.image : '';
  const size = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4000 ? n : 0;
  const tabs = (Array.isArray(body.tabs) ? body.tabs : []).slice(0, 20).flatMap(raw => {
    const tab = raw as Record<string, unknown>;
    return typeof tab?.id === 'string' && /^[A-Za-z0-9]{1,64}$/.test(tab.id)
      ? [{ id: tab.id, title: String(tab.title ?? '').slice(0, 120), url: String(tab.url ?? '').slice(0, 300) }] : [];
  });
  const busy = body.busy === 'render' || body.busy === 'post' ? body.busy : null;
  const answer = pushFrame(body.machine, {
    image, width: size(body.width), height: size(body.height), tabs,
    tabId: typeof body.tabId === 'string' && tabs.some(tab => tab.id === body.tabId) ? body.tabId : null,
    busy, controlling: body.controlling === true, note: typeof body.note === 'string' ? body.note.slice(0, 160) : undefined,
  });
  return Response.json(answer, { headers: privateHeaders });
}
