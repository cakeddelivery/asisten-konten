import { accessMode, privateHeaders } from '@/lib/private-access';
import { OAUTH_COOKIE, googleConfigured, googleStart } from '@/lib/google-auth';
import { loginError } from '@/lib/auth-response';
import { safeNext } from '@/lib/sign-in';
import { REF_COOKIE, affiliateCodePattern } from '@/lib/affiliate';
import { NextResponse } from 'next/server';

// "Masuk / Daftar dengan Google" links here; the browser goes on to Google's account chooser.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return new Response(null, { status: 503, headers: privateHeaders });
  if (!googleConfigured()) return loginError('google_unconfigured');
  const params = new URL(request.url).searchParams;
  const { url, cookie } = googleStart(safeNext(params.get('next')));
  const response = NextResponse.redirect(url, { status: 303, headers: privateHeaders });
  const ref = (params.get('ref') ?? '').toUpperCase();
  if (affiliateCodePattern.test(ref)) response.cookies.set(REF_COOKIE, ref, { httpOnly: true, secure: (process.env.ASKO_PRIVATE_ORIGIN ?? '').startsWith('https:'), sameSite: 'lax', path: '/', maxAge: 30 * 24 * 3600 });
  response.cookies.set(OAUTH_COOKIE, cookie, { httpOnly: true, secure: (process.env.ASKO_PRIVATE_ORIGIN ?? '').startsWith('https:'), sameSite: 'lax', path: '/api/auth/google', maxAge: 600 });
  return response;
}
