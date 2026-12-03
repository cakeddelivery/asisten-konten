import { NextResponse } from 'next/server';
import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { shopAuthorizeUrl, tiktokShopConfig } from '@/lib/tiktok-shop';

// Starts the TikTok Shop creator authorization: a single-use state is stored, then the browser goes to TikTok.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  if (!tiktokShopConfig()) return NextResponse.redirect(new URL('/dashboard/settings?shop=unconfigured#tiktok-shop', process.env.ASKO_PRIVATE_ORIGIN), { headers: privateHeaders });
  return NextResponse.redirect(shopAuthorizeUrl(), { headers: privateHeaders });
}
