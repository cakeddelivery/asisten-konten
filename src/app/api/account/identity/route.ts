import { NextResponse } from 'next/server';
import { USER_COOKIE, USER_SESSION_SECONDS, createUserSession, getAccount, saveIdentity } from '@/lib/accounts';
import { accessMode, currentAccount, privateHeaders } from '@/lib/private-access';

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: privateHeaders });

// The identity form (/daftar) saves here: full name, WhatsApp, username and, on first save, the password.
export async function POST(request: Request) {
  if (accessMode() !== 'private') return reply({ error: 'unavailable' }, 503);
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return reply({ error: 'origin' }, 403);
  const account = currentAccount(request.headers);
  if (!account || account.id === 'owner') return reply({ error: 'account' }, 401);
  const body = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
  const text = (key: string, max: number) => typeof body?.[key] === 'string' ? (body[key] as string).slice(0, max) : '';
  const error = saveIdentity(account.id, { fullName: text('fullName', 200), whatsapp: text('whatsapp', 40), username: text('username', 60),
    password: text('password', 200) || undefined });
  if (error) return reply({ error }, 422);
  const updated = getAccount(account.id)!;
  const response = reply({ ok: true });
  // A new password changed the session version; this browser stays signed in with a fresh cookie.
  const session = createUserSession(updated);
  if (session) response.cookies.set(USER_COOKIE, session, { httpOnly: true, secure: (process.env.ASKO_PRIVATE_ORIGIN ?? '').startsWith('https:'), sameSite: 'lax', path: '/', maxAge: USER_SESSION_SECONDS });
  return response;
}
