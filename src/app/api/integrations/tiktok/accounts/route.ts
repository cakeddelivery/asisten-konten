import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { listTikTokAccounts, setActiveTikTokAccount, tiktokAccountIds } from '@/lib/tiktok';
import { z } from 'zod';

function gate(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
}
export async function GET(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  return Response.json({ accounts: await listTikTokAccounts() }, { headers: privateHeaders });
}
export async function POST(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return Response.json(null, { status: 403 });
  const parsed = z.object({ openId: z.string().min(1).max(200) }).safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return Response.json({ code: 'invalid_account' }, { status: 400, headers: privateHeaders });
  if (!tiktokAccountIds().includes(parsed.data.openId)) return Response.json({ code: 'unknown_account' }, { status: 404, headers: privateHeaders });
  setActiveTikTokAccount(parsed.data.openId);
  return Response.json({ ok: true }, { headers: privateHeaders });
}