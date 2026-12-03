import { NextResponse } from 'next/server';
import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { TTS_POST_SCOPE, TikTokShopError, connectShopCreator, takeShopState } from '@/lib/tiktok-shop';

// TikTok Shop sends the creator back here with ?code=…&state=…. The state must be one this server made (single use,
// 15 minutes) and the browser must be signed in as the owner or a super admin.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  const params = new URL(request.url).searchParams;
  let result = 'invalid';
  if (authorizedHeaders(request.headers) && takeShopState(params.get('state') ?? '')) {
    const code = params.get('code');
    if (!code) result = 'cancelled';
    else {
      try {
        const connected = await connectShopCreator(code);
        result = connected.scopes.includes(TTS_POST_SCOPE) ? 'connected' : 'missing_scope';
      } catch (error) { result = error instanceof TikTokShopError && error.code === 'not_creator' ? 'not_creator' : 'failed'; }
    }
  }
  return NextResponse.redirect(new URL(`/dashboard/settings?shop=${result}#tiktok-shop`, process.env.ASKO_PRIVATE_ORIGIN), { headers: privateHeaders });
}
