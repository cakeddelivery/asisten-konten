// Limits wrong sign-in attempts, in memory: enough to make guessing a password pointless while a person who mistypes
// a few times is never locked out for long. Counted twice: per address, and per account name, so changing (or
// faking) the address does not buy more guesses at one account.
export const SIGN_IN_LIMIT = 10;
export const SIGN_IN_NAME_LIMIT = 30;
export const SIGN_IN_WINDOW_MS = 15 * 60_000;
const failures = new Map<string, { count: number; since: number }>();
const nameKey = (username: string) => 'name:' + username.trim().toLowerCase().slice(0, 200);

function blocked(key: string, limit: number, now: number) {
  const entry = failures.get(key);
  if (!entry || now - entry.since > SIGN_IN_WINDOW_MS) return false;
  return entry.count >= limit;
}
function count(key: string, now: number) {
  const entry = failures.get(key);
  if (!entry || now - entry.since > SIGN_IN_WINDOW_MS) { failures.delete(key); failures.set(key, { count: 1, since: now }); }
  else entry.count++;
  // Kept small: expired entries go first, then the oldest. Never everything at once, which would wipe live limits.
  if (failures.size > 10_000) {
    for (const [name, item] of failures) if (now - item.since > SIGN_IN_WINDOW_MS) failures.delete(name);
    for (const name of failures.keys()) { if (failures.size <= 9_000) break; failures.delete(name); }
  }
}

export function signInBlocked(address: string, now = Date.now(), username?: string) {
  return blocked(address, SIGN_IN_LIMIT, now) || (!!username?.trim() && blocked(nameKey(username), SIGN_IN_NAME_LIMIT, now));
}
export function recordSignInFailure(address: string, now = Date.now(), username?: string) {
  count(address, now);
  if (username?.trim()) count(nameKey(username), now);
}
export function clearSignInFailures(address: string, username?: string) {
  failures.delete(address);
  if (username?.trim()) failures.delete(nameKey(username));
}

// The visitor's address as the reverse proxy saw it. The proxy appends the address it received from to
// X-Forwarded-For, so the trustworthy entry is counted from the END (one per proxy, ASKO_TRUSTED_PROXIES, default 1);
// entries before it are whatever the visitor chose to send.
export function clientAddress(headers: Headers) {
  const hops = Math.max(1, Math.min(5, Number(process.env.ASKO_TRUSTED_PROXIES) || 1));
  const chain = (headers.get('x-forwarded-for') ?? '').split(',').map(item => item.trim()).filter(Boolean);
  return chain.length ? chain[Math.max(0, chain.length - hops)].slice(0, 64) : 'local';
}

// Only a page inside the dashboard may be the destination after signing in, so the form cannot be used to send
// someone to another site.
export function safeNext(value: unknown) {
  const next = typeof value === 'string' ? value : '';
  return /^\/dashboard(\/[A-Za-z0-9_-]+)*\/?$/.test(next) ? next : '/dashboard';
}
