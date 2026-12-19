import { accessMode, privateHeaders, readCookie } from '@/lib/private-access';
import { OAUTH_COOKIE, googleConfigured, googleProfile, readOAuthCookie } from '@/lib/google-auth';
import { signInWithGoogle } from '@/lib/accounts';
import { loginError, signedInResponse } from '@/lib/auth-response';
import { timingSafeEqual } from 'node:crypto';
import { REF_COOKIE, bindReferral } from '@/lib/affiliate';

// Google sends the browser back here with a one-time code. A new email becomes a Free account and goes on to the
// identity form; a known one is signed in.
export async function GET(request: Request) {
  if (accessMode() !== 'private' || !googleConfigured()) return new Response(null, { status: 503, headers: privateHeaders });
  const params = new URL(request.url).searchParams;
  const saved = readOAuthCookie(readCookie(request.headers.get('cookie'), OAUTH_COOKIE));
  const state = params.get('state') ?? '', code = params.get('code') ?? '';
  if (params.get('error')) return clear(loginError('google_cancelled'));
  if (!saved || !code || state.length !== saved.state.length || !timingSafeEqual(Buffer.from(state), Buffer.from(saved.state))) {
    return clear(loginError('google_failed'));
  }
  try {
    const profile = await googleProfile(code, saved.verifier);
    const { account, created } = signInWithGoogle(profile);
    // An affiliate link binds only the account it actually brought in: a brand-new registration, never an old user.
    if (created) { try { bindReferral(account.id, readCookie(request.headers.get('cookie'), REF_COOKIE)); } catch { /* referral never blocks sign-in */ } }
    if (account.status !== 'active') return clear(loginError('suspended'));
    return clear(signedInResponse(account, saved.next, request.headers));
  } catch { return clear(loginError('google_failed', saved.next)); }
}
function clear(response: Response & { cookies?: { set: (name: string, value: string, options: object) => void } }) {
  response.cookies?.set(OAUTH_COOKIE, '', { httpOnly: true, secure: (process.env.ASKO_PRIVATE_ORIGIN ?? '').startsWith('https:'), sameSite: 'lax', path: '/api/auth/google', maxAge: 0 });
  response.cookies?.set(REF_COOKIE, '', { httpOnly: true, secure: (process.env.ASKO_PRIVATE_ORIGIN ?? '').startsWith('https:'), sameSite: 'lax', path: '/', maxAge: 0 });
  return response;
}
