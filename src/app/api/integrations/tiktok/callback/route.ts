import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectTikTok, tiktokCallback, tiktokConfig } from '@/lib/tiktok';

export async function GET(request: NextRequest) {
  const config = tiktokConfig();
  if (accessMode() !== 'private' || !config) return denied(503);
  // TikTok redirects the user's browser here without AsKO's HTTP Basic Authorization header.
  // Behind ngrok/reverse proxies Next sees the internal http://127.0.0.1 origin, while the
  // browser used the public HTTPS callback. Trust only the proxy-reported public origin when
  // both forwarded headers are present, then require an exact match with our configured origin.
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0].trim();
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0].trim();
  const browserOrigin = forwardedHost && forwardedProto
    ? `${forwardedProto}://${forwardedHost}` : request.nextUrl.origin;
  if (browserOrigin !== config.origin) return new Response(null,{status:403,headers:privateHeaders});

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
