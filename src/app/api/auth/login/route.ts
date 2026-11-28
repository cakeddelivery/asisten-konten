import { NextResponse } from 'next/server';
import { SESSION_COOKIE, SESSION_SECONDS, accessMode, createSession, credentialsMatch, privateHeaders } from '@/lib/private-access';
import { clearSignInFailures, recordSignInFailure, safeNext, signInBlocked } from '@/lib/sign-in';

// The /login form posts here. A correct name and password set a session cookie and open the dashboard; anything
// else goes back to the form with a short reason.
export async function POST(request: Request) {
  const origin = process.env.ASKO_PRIVATE_ORIGIN;
  if (accessMode() !== 'private' || !origin) return new Response(null, {status: 503, headers: privateHeaders});
  // The form can only be sent from AsKO's own pages.
  if (request.headers.get('origin') !== origin) return new Response(null, {status: 403, headers: privateHeaders});
  const form = await request.formData().catch(() => undefined);
  const next = safeNext(form?.get('next'));
  const back = (error: string) => {
    const url = new URL('/login', origin);
    url.searchParams.set('error', error);
    if (next !== '/dashboard') url.searchParams.set('next', next);
    return NextResponse.redirect(url, {status: 303, headers: privateHeaders});
  };
  const address = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (signInBlocked(address)) return back('blocked');
  const username = String(form?.get('username') ?? ''), password = String(form?.get('password') ?? '');
  if (!credentialsMatch(username, password)) { recordSignInFailure(address); return back('invalid'); }
  clearSignInFailures(address);
  const session = createSession();
  if (!session) return back('unavailable');
  const response = NextResponse.redirect(new URL(next, origin), {status: 303, headers: privateHeaders});
  response.cookies.set(SESSION_COOKIE, session, {
    httpOnly: true, secure: origin.startsWith('https:'), sameSite: 'lax', path: '/', maxAge: SESSION_SECONDS,
  });
  return response;
}
