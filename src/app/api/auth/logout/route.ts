import { NextResponse } from 'next/server';
import { SESSION_COOKIE, privateHeaders } from '@/lib/private-access';
import { USER_COOKIE } from '@/lib/accounts';

// "Keluar" in the dashboard posts here: the session cookie is removed and the browser lands on the sign-in form.
export async function POST(request: Request) {
  const origin = process.env.ASKO_PRIVATE_ORIGIN;
  if (!origin) return new Response(null, {status: 503, headers: privateHeaders});
  if (request.headers.get('origin') !== origin) return new Response(null, {status: 403, headers: privateHeaders});
  const response = NextResponse.redirect(new URL('/login?keluar=1', origin), {status: 303, headers: privateHeaders});
  for (const name of [SESSION_COOKIE, USER_COOKIE]) response.cookies.set(name, '', {httpOnly: true, secure: origin.startsWith('https:'), sameSite: 'lax', path: '/', maxAge: 0});
  return response;
}
