import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { connectTikTok, tiktokCallback, tiktokConfig } from '@/lib/tiktok';

export async function GET(request: NextRequest) {
  const config = tiktokConfig();
  if (accessMode() !== 'private' || !config) return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);

  const params = request.nextUrl.searchParams;
  const state = params.get('state') ?? '';
  const expected = request.cookies.get('__Secure-asko-tiktok-state')?.value ?? '';
  const validState = /^[a-f0-9]{64}$/.test(state) && /^[a-f0-9]{64}$/.test(expected)
    && timingSafeEqual(Buffer.from(state), Buffer.from(expected));
  let result = 'invalid';
  if (validState) {
    const code = params.get('code');
    if (params.get('error') === 'access_denied') result = 'cancelled';
    else if (code && !params.has('error')) {
      try {
        await connectTikTok(code, config);
        result = 'connected';
      } catch {
        result = 'failed';
      }
    } else result = 'failed';
  }

  const destination = new URL('/dashboard/settings', config.origin);
  destination.searchParams.set('tiktok', result);
  const response = NextResponse.redirect(destination, {
    status: 303, headers: { ...privateHeaders, 'Referrer-Policy': 'no-referrer' },
  });
  if (validState) response.cookies.set('__Secure-asko-tiktok-state', '', {
    httpOnly: true, secure: true, sameSite: 'lax', path: tiktokCallback, maxAge: 0,
  });
  return response;
}
