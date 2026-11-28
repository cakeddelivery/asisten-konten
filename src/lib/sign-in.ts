// Limits wrong sign-in attempts per address, in memory: enough to make guessing the password pointless while a
// person who mistypes a few times is never locked out for long.
export const SIGN_IN_LIMIT = 10;
export const SIGN_IN_WINDOW_MS = 15 * 60_000;
const failures = new Map<string, { count: number; since: number }>();

export function signInBlocked(address: string, now = Date.now()) {
  const entry = failures.get(address);
  if (!entry || now - entry.since > SIGN_IN_WINDOW_MS) return false;
  return entry.count >= SIGN_IN_LIMIT;
}
export function recordSignInFailure(address: string, now = Date.now()) {
  const entry = failures.get(address);
  if (!entry || now - entry.since > SIGN_IN_WINDOW_MS) failures.set(address, { count: 1, since: now });
  else entry.count++;
  if (failures.size > 10_000) failures.clear();
}
export function clearSignInFailures(address: string) { failures.delete(address); }

// Only a page inside the dashboard may be the destination after signing in, so the form cannot be used to send
// someone to another site.
export function safeNext(value: unknown) {
  const next = typeof value === 'string' ? value : '';
  return /^\/dashboard(\/[A-Za-z0-9_-]+)*\/?$/.test(next) ? next : '/dashboard';
}
