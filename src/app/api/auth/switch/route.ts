import { NextResponse } from 'next/server';
import { privateHeaders } from '@/lib/private-access';
import { switchTo } from '@/lib/account-sessions';

// Switches to another account already signed in to this browser.
export async function POST(request: Request) {
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return Response.json({ code: 'origin' }, { status: 403, headers: privateHeaders });
  const body = await request.json().catch(() => undefined) as { id?: unknown } | undefined;
  const response = NextResponse.json({ ok: true }, { headers: privateHeaders });
  if (typeof body?.id !== 'string' || !switchTo(response, request.headers, body.id)) return Response.json({ code: 'not_signed_in' }, { status: 404, headers: privateHeaders });
  return response;
}
