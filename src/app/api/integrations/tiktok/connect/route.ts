import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { disconnectTikTok, tiktokCallback, tiktokConfig, tiktokConfigurationStatus } from '@/lib/tiktok';

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return new Response(null, { status: 403, headers: privateHeaders });
  const config = tiktokConfig();
  if (!config) return Response.json({code:'tiktok_oauth_unconfigured',...tiktokConfigurationStatus()}, {status:503,headers:privateHeaders});

  const state = randomBytes(32).toString('hex');
  const url = new URL('https://www.tiktok.com/v2/auth/authorize/');
  url.search = new URLSearchParams({
    client_key: config.key, response_type: 'code',
    scope: 'user.info.basic,user.info.profile,video.upload' + (process.env.TIKTOK_DIRECT_POST === 'true' ? ',video.publish' : ''),
    redirect_uri: config.redirect, state,
  }).toString();
  if (new URL(request.url).searchParams.get('switch') === '1') url.searchParams.set('disable_auto_auth', '1');
  const response = NextResponse.json({ authorizationUrl: url.toString() }, { headers: privateHeaders });
  response.cookies.set('__Secure-asko-tiktok-state', state, {
    httpOnly: true, secure: true, sameSite: 'lax', path: tiktokCallback, maxAge: 600,
  });
  return response;
}

export async function DELETE(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return new Response(null, { status: 403, headers: privateHeaders });
  try {
    disconnectTikTok();
    const response = new NextResponse(null, { status: 204, headers: privateHeaders });
    response.cookies.set('__Secure-asko-tiktok-state', '', {
      httpOnly: true, secure: true, sameSite: 'lax', path: tiktokCallback, maxAge: 0,
    });
    return response;
  } catch {
    return denied(503);
  }
}
