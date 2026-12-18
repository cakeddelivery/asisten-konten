import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { USER_COOKIE, accountFromSession, ownerAccount, parseUserSession, type Account } from './accounts';

export function accessMode() {
  if (!process.env.ASKO_PRIVATE_ORIGIN && !process.env.ASKO_PRIVATE_PASSWORD &&
      !process.env.ASKO_STORAGE_KEY && !process.env.ASKO_DB_PATH) return 'demo';
  const origin = process.env.ASKO_PRIVATE_ORIGIN;
  try {
    const url = new URL(origin ?? '');
    const localDevelopmentOrigin = process.env.NODE_ENV === 'development' && url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
    if ((url.protocol === 'https:' || localDevelopmentOrigin) && url.origin === origin &&
        (process.env.ASKO_PRIVATE_PASSWORD?.length ?? 0) >= 32 &&
        /^[0-9a-f]{64}$/i.test(process.env.ASKO_STORAGE_KEY ?? '') &&
        process.env.ASKO_DB_PATH) return 'private';
  } catch { /* Incomplete configuration stays closed. */ }
  return 'unavailable';
}

export function authorized(header: string | null) {
  const password = process.env.ASKO_PRIVATE_PASSWORD;
  if (!password || !header || header.length > 2048) return false;
  const expected = 'Basic ' + Buffer.from('owner:' + password).toString('base64');
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header), digest(expected));
}

export const privateHeaders = {'Cache-Control':'private, no-store', 'X-Robots-Tag':'noindex'};

// CSRF defense-in-depth for owner writes that spend Flow credits or purge
// data: the dashboard's own origin only, like accountRequest writes.
export function sameOriginWrite(request: Request) {
  return request.headers.get('origin') === process.env.ASKO_PRIVATE_ORIGIN;
}
// No WWW-Authenticate header: browsers would answer it with their own password popup. People sign in on /login;
// the connector and scripts send their Basic credentials up front and do not need the challenge.
export function denied(status: 401 | 403 | 503) {
  return new Response(null, {status, headers: privateHeaders});
}

// ---- Sign-in for people (a form on /login and a session cookie) ----

export const SESSION_COOKIE = 'asko_session';
export const SESSION_SECONDS = 30 * 24 * 3600;
const digest = (value: string) => createHash('sha256').update(value).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

// The owner's sign-in name. Only the password is a secret; the name can be chosen with ASKO_OWNER_USERNAME.
export function ownerUsername() { return process.env.ASKO_OWNER_USERNAME?.trim() || 'owner'; }

export function credentialsMatch(username: string, password: string) {
  const expected = process.env.ASKO_PRIVATE_PASSWORD;
  if (!expected || username.length > 200 || password.length > 1024) return false;
  // Both are compared every time, so the response time does not tell which of the two was wrong.
  const nameOk = same(username.trim(), ownerUsername());
  const passwordOk = same(password, expected);
  return nameOk && passwordOk;
}

// The session key changes with the password (and the storage key), so changing the password signs every browser out.
function sessionKey() {
  const password = process.env.ASKO_PRIVATE_PASSWORD, storage = process.env.ASKO_STORAGE_KEY;
  return password && storage ? createHash('sha256').update(`asko-session\0${password}\0${storage}`).digest() : undefined;
}
function sign(expires: number, key: Buffer) { return createHmac('sha256', key).update('owner.' + expires).digest('base64url'); }

export function createSession(now = Date.now()) {
  const key = sessionKey();
  if (!key) return undefined;
  const expires = Math.floor(now / 1000) + SESSION_SECONDS;
  return `${expires}.${sign(expires, key)}`;
}

export function validSession(value: string | undefined | null, now = Date.now()) {
  const key = sessionKey();
  if (!key || !value || value.length > 200) return false;
  const [expiresText, signature] = value.split('.');
  const expires = Number(expiresText);
  if (!Number.isSafeInteger(expires) || !signature || expires * 1000 <= now) return false;
  return same(signature, sign(expires, key));
}

export function readCookie(header: string | null, name: string) {
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

type Headers = { get(name: string): string | null };
// Who is making the request: the owner (Basic credentials from the connector and scripts, or the owner's own
// sign-in), or a signed-in Asiko account. Undefined when nobody is signed in.
export function currentAccount(headers: Headers): Account | undefined {
  if (authorized(headers.get('authorization')) || validSession(readCookie(headers.get('cookie'), SESSION_COOKIE))) return ownerAccount();
  return accountFromSession(readCookie(headers.get('cookie'), USER_COOKIE));
}
// A request may use the production side (TikTok, Flow, connector, the owner's workspace) when it comes from the
// owner or a super admin. Ordinary accounts only reach their own workspace.
export function authorizedHeaders(headers: Headers) {
  return currentAccount(headers)?.role === 'super_admin';
}
// Fast check for the proxy in front of /dashboard: a signature that is valid and not expired, no database read.
export function signedIn(headers: Headers) {
  const cookie = headers.get('cookie');
  return authorized(headers.get('authorization')) || validSession(readCookie(cookie, SESSION_COOKIE)) || !!parseUserSession(readCookie(cookie, USER_COOKIE));
}
