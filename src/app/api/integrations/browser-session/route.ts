import { z } from 'zod';
import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { adoptExtensionTikTok, listBrowserSessions, storeBrowserSession } from '@/lib/browser-session';
import { adoptBrowserAccount } from '@/lib/tiktok';

// The ASIKO Chrome extension (extension/popup.js) hands over the sessions of the owner's own browser here:
// the TikTok session cookie and Google's sign-in cookies. Allowed to the owner, a super admin, or a connector
// token (the extension uses the token of the dashboard's installer). The sessions are stored encrypted
// (lib/browser-session); a TikTok session also becomes an account Asiko can post to.
const cookie = z.strictObject({ name: z.string().min(1).max(200), value: z.string().min(1).max(2000), domain: z.string().max(200), path: z.string().max(100) });
const bodySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tiktok'), sessionid: z.string().min(10).max(200), handle: z.string().max(64).optional(), name: z.string().max(80).optional() }),
  z.strictObject({ kind: z.literal('google'), cookies: z.array(cookie).min(1).max(80) }),
]);

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const body = await request.json().catch(() => undefined);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return Response.json({ code: 'invalid_session' }, { status: 400, headers: privateHeaders });
  try {
    const stored = storeBrowserSession(parsed.data);
    // A TikTok session with a readable username becomes an account Asiko can post to (the first one is adopted
    // as the active account when none is chosen yet). Without a username nothing can be posted yet.
    if (stored.kind === 'tiktok' && stored.account && !stored.account.startsWith('akun-extension-')) {
      if (adoptExtensionTikTok(stored.account)) adoptBrowserAccount(['browser:' + stored.account]);
    }
    return Response.json({ ok: true, id: stored.id, kind: stored.kind, account: stored.account }, { headers: privateHeaders });
  } catch {
    return Response.json({ code: 'session_not_stored' }, { status: 500, headers: privateHeaders });
  }
}

// What is stored, without the sessions themselves (they are the owner's logins and never leave the server again).
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  return Response.json({ sessions: listBrowserSessions() }, { headers: privateHeaders });
}