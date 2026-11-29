import { createHash, randomBytes } from 'node:crypto';

// Google sign-in (OpenID Connect, authorization code + PKCE). Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET from a
// Google Cloud "Web application" OAuth client whose redirect URI is <ASKO_PRIVATE_ORIGIN>/api/auth/google/callback.
export const OAUTH_COOKIE = 'asiko_oauth';
export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.ASKO_PRIVATE_ORIGIN);
export const googleRedirectUri = () => `${process.env.ASKO_PRIVATE_ORIGIN}/api/auth/google/callback`;

export function googleStart(next: string) {
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!, redirect_uri: googleRedirectUri(), response_type: 'code',
    scope: 'openid email profile', state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  }).toString();
  // state, verifier and the page to return to travel in a short-lived httpOnly cookie, never in the URL.
  return { url, cookie: `${state}.${verifier}.${Buffer.from(next).toString('base64url')}` };
}

export function readOAuthCookie(value: string | undefined) {
  const [state, verifier, next] = (value ?? '').split('.');
  if (!state || !verifier) return undefined;
  return { state, verifier, next: next ? Buffer.from(next, 'base64url').toString('utf8') : '/dashboard' };
}

// Exchanges the code and reads the verified Google profile. Throws on anything unexpected.
export async function googleProfile(code: string, verifier: string) {
  const token = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({ code, code_verifier: verifier, client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!, redirect_uri: googleRedirectUri(), grant_type: 'authorization_code' }),
  });
  if (!token.ok) throw Error('google_token');
  const { access_token } = await token.json() as { access_token?: string };
  if (!access_token) throw Error('google_token');
  const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(15_000),
  });
  if (!info.ok) throw Error('google_profile');
  const profile = await info.json() as { sub?: string; email?: string; email_verified?: boolean; name?: string };
  if (!profile.sub || !profile.email || profile.email_verified !== true) throw Error('google_unverified');
  return { sub: profile.sub, email: profile.email, name: profile.name };
}
