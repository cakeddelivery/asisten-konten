import { accessMode, privateHeaders } from '@/lib/private-access';
import { OAUTH_COOKIE, googleConfigured, googleStart } from '@/lib/google-auth';
import { loginError } from '@/lib/auth-response';
import { safeNext } from '@/lib/sign-in';
import { NextResponse } from 'next/server';

// "Masuk / Daftar dengan Google" links here; the browser goes on to Google's account chooser.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return new Response(null, { status: 503, headers: privateHeaders });
  if (!googleConfigured()) return loginError('google_unconfigured');
  const { url, cookie } = googleStart(safeNext(new URL(request.url).searchParams.get('next')));
  const response = NextResponse.redirect(url, { status: 303, headers: privateHeaders });
  response.cookies.set(OAUTH_COOKIE, cookie, { httpOnly: true, secure: (process.env.ASKO_PRIVATE_ORIGIN ?? '').startsWith('https:'), sameSite: 'lax', path: '/api/auth/google', maxAge: 600 });
  return response;
}
