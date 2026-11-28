import { NextResponse } from 'next/server';
import { USER_COOKIE, USER_SESSION_SECONDS, createUserSession, profileComplete, type Account } from './accounts';
import { SESSION_COOKIE, privateHeaders } from './private-access';
import { safeNext } from './sign-in';

const secure = () => (process.env.ASKO_PRIVATE_ORIGIN ?? '').startsWith('https:');
export function redirectTo(path: string, status: 303 | 307 = 303) {
  return NextResponse.redirect(new URL(path, process.env.ASKO_PRIVATE_ORIGIN), { status, headers: privateHeaders });
}
export function loginError(error: string, next?: string) {
  const query = new URLSearchParams({ error });
  if (next && next !== '/dashboard') query.set('next', next);
  return redirectTo('/login?' + query);
}
// Signs the account in and sends it on: to the identity form while it is incomplete, otherwise to `next`.
export function signedInResponse(account: Account, next: unknown) {
  const session = createUserSession(account);
  if (!session) return loginError('unavailable');
  const target = safeNext(next);
  const response = redirectTo(profileComplete(account) ? target : '/daftar?next=' + encodeURIComponent(target));
  response.cookies.set(USER_COOKIE, session, { httpOnly: true, secure: secure(), sameSite: 'lax', path: '/', maxAge: USER_SESSION_SECONDS });
  // One person, one session: an old owner session in the same browser is dropped.
  response.cookies.set(SESSION_COOKIE, '', { httpOnly: true, secure: secure(), sameSite: 'lax', path: '/', maxAge: 0 });
  return response;
}
