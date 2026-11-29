import { NextResponse } from 'next/server';
import { SESSION_COOKIE, privateHeaders } from '@/lib/private-access';
import { signOut } from '@/lib/account-sessions';

// "Keluar" posts here. scope=all signs every account in this browser out; otherwise only the current one, and the
// next remembered account takes over (like Google's account menu).
export async function POST(request: Request) {
  const origin = process.env.ASKO_PRIVATE_ORIGIN;
  if (!origin) return new Response(null, {status: 503, headers: privateHeaders});
  if (request.headers.get('origin') !== origin) return new Response(null, {status: 403, headers: privateHeaders});
  const form = await request.formData().catch(() => undefined);
  const all = form?.get('scope') === 'all';
  const response = NextResponse.redirect(new URL('/login?keluar=1', origin), {status: 303, headers: privateHeaders});
  response.cookies.set(SESSION_COOKIE, '', {httpOnly: true, secure: origin.startsWith('https:'), sameSite: 'lax', path: '/', maxAge: 0});
  if (signOut(response, request.headers, all)) response.headers.set('location', new URL('/dashboard', origin).toString());
  return response;
}
