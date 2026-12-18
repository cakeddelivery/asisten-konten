import { accessMode, authorizedHeaders, denied, privateHeaders, sameOriginWrite } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { listBrowserSessions, purgeBrowserSessions } from '@/lib/browser-session';

// Cookie/session storage is disabled. Login stays inside the connector Chrome
// profile on the owner's PC/VPS; Asiko never receives or stores Google/TikTok
// cookies or session IDs. This endpoint only reports/purges legacy metadata.
export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  return Response.json({ code: 'session_storage_disabled', message: 'Login dilakukan langsung di Chrome connector; Asiko tidak menyimpan cookie/sesi.' },
    { status: 410, headers: privateHeaders });
}

export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  return Response.json({ sessions: listBrowserSessions(), storageDisabled: true }, { headers: privateHeaders });
}

export async function DELETE(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  if (!sameOriginWrite(request)) return denied(403);
  const body = await request.json().catch(() => undefined) as { confirm?: unknown } | undefined;
  if (body?.confirm !== true) return Response.json({ code: 'confirm_required' }, { status: 400, headers: privateHeaders });
  return Response.json({ ok: true, purged: purgeBrowserSessions() }, { headers: privateHeaders });
}
