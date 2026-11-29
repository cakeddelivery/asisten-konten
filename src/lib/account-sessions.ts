import type { NextResponse } from 'next/server';
import { USER_COOKIE, USER_SESSION_SECONDS, accountFromSession, effectivePlan, parseUserSession, type Account } from './accounts';
import { readCookie } from './private-access';

// Several Asiko accounts in one browser, like Google: every account signed in here is remembered (its own signed
// session), and the account menu switches between them without typing a password again. Each remembered session
// is checked again on every switch, so a suspended account or a changed password drops out by itself.
export const REMEMBER_COOKIE = 'asiko_accounts';
const MAX_ACCOUNTS = 5;
type Headers = { get(name: string): string | null };
const secure = () => (process.env.ASKO_PRIVATE_ORIGIN ?? '').startsWith('https:');

function tokens(headers: Headers) {
  const cookie = headers.get('cookie');
  const list = (readCookie(cookie, REMEMBER_COOKIE) ?? '').split('~').filter(Boolean);
  const current = readCookie(cookie, USER_COOKIE);
  return [...(current ? [current] : []), ...list].filter(token => !!parseUserSession(token)).slice(0, MAX_ACCOUNTS * 2);
}

// The accounts this browser is signed in to, the current one first; one entry per account.
export function rememberedAccounts(headers: Headers) {
  const seen = new Set<string>();
  const result: { account: Account; token: string }[] = [];
  for (const token of tokens(headers)) {
    const account = accountFromSession(token);
    if (!account || seen.has(account.id)) continue;
    seen.add(account.id);
    result.push({ account, token });
  }
  return result.slice(0, MAX_ACCOUNTS);
}

export function publicAccount(account: Account, active: boolean) {
  return { id: account.id, fullName: account.fullName ?? '', email: account.email, username: account.username ?? '', role: account.role, plan: effectivePlan(account), active };
}

function setRemembered(response: NextResponse, list: string[]) {
  response.cookies.set(REMEMBER_COOKIE, list.join('~'), { httpOnly: true, secure: secure(), sameSite: 'lax', path: '/', maxAge: list.length ? USER_SESSION_SECONDS : 0 });
}
function setCurrent(response: NextResponse, token: string | undefined) {
  response.cookies.set(USER_COOKIE, token ?? '', { httpOnly: true, secure: secure(), sameSite: 'lax', path: '/', maxAge: token ? USER_SESSION_SECONDS : 0 });
}

// Signs `session` in as the current account and keeps the other accounts of this browser remembered.
export function signInKeepingOthers(response: NextResponse, headers: Headers, session: string, accountId: string) {
  const others = rememberedAccounts(headers).filter(item => item.account.id !== accountId).map(item => item.token);
  setCurrent(response, session);
  setRemembered(response, [session, ...others].slice(0, MAX_ACCOUNTS));
}

// Makes another remembered account the current one. False when it is not (or no longer) signed in here.
export function switchTo(response: NextResponse, headers: Headers, accountId: string) {
  const list = rememberedAccounts(headers);
  const target = list.find(item => item.account.id === accountId);
  if (!target) return false;
  setCurrent(response, target.token);
  setRemembered(response, [target.token, ...list.filter(item => item !== target).map(item => item.token)]);
  return true;
}

// Signs the current account out. With `all`, every account in this browser; otherwise the next one takes over.
// Returns whether another account is still signed in.
export function signOut(response: NextResponse, headers: Headers, all: boolean) {
  const rest = all ? [] : rememberedAccounts(headers).slice(1);
  setCurrent(response, rest[0]?.token);
  setRemembered(response, rest.map(item => item.token));
  return rest.length > 0;
}
