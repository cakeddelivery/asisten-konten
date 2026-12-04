import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// TikTok accounts that are signed in to a connector's Chrome window (e.g. the VPS Chrome where the owner logged in to
// TikTok once), not connected through TikTok's API. The connector reads which account is signed in and reports it;
// videos for such an account are posted by the connector itself, in that window, through TikTok Studio.
// No token or cookie ever reaches the server: only the account's public username.
export const BROWSER_PREFIX = 'browser:';
export const isBrowserAccount = (id?: string | null): id is string => typeof id === 'string' && id.startsWith(BROWSER_PREFIX);
export const browserAccountId = (username: string) => BROWSER_PREFIX + username.replace(/^@/, '').toLowerCase();
export const browserUsername = (id: string) => id.slice(BROWSER_PREFIX.length);
export const validUsername = (value: unknown): value is string => typeof value === 'string' && /^@?[A-Za-z0-9_.]{2,24}$/.test(value);
// An account no connector has seen for this long is shown as expired (Chrome closed, signed out, machine gone).
export const BROWSER_SEEN_MS = 24 * 3600_000;

export type BrowserAccount = { accountId: string; username: string; displayName?: string; machine: string; profileId: string; seenAt: number };

function withDatabase<T>(run: (db: DatabaseSync) => T): T {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) throw new Error('Absolute database path required');
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS browser_tiktok(account_id TEXT PRIMARY KEY, username TEXT NOT NULL, display_name TEXT,
        machine TEXT NOT NULL, profile_id TEXT NOT NULL, seen_at INTEGER NOT NULL)`);
    return run(db);
  } finally { db.close(); }
}

// Stores what one connector machine reported: [{ profileId, username, displayName }] for each Chrome window signed in
// to TikTok. Entries that are not a plain TikTok username are ignored. Returns the ids that were recorded.
export function recordBrowserAccounts(machine: string, reported: unknown, now = Date.now()) {
  if (!Array.isArray(reported)) return [];
  const items = reported.slice(0, 20).flatMap(item => {
    const value = item as { profileId?: unknown; username?: unknown; displayName?: unknown };
    if (!validUsername(value?.username) || typeof value.profileId !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(value.profileId)) return [];
    const displayName = typeof value.displayName === 'string' ? value.displayName.replace(/\s+/g, ' ').trim().slice(0, 80) || undefined : undefined;
    return [{ accountId: browserAccountId(value.username), username: value.username.replace(/^@/, ''), displayName, profileId: value.profileId }];
  });
  if (!items.length) return [];
  withDatabase(db => {
    const upsert = db.prepare(`INSERT INTO browser_tiktok(account_id,username,display_name,machine,profile_id,seen_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET username=excluded.username, display_name=COALESCE(excluded.display_name, browser_tiktok.display_name),
        machine=excluded.machine, profile_id=excluded.profile_id, seen_at=excluded.seen_at`);
    for (const item of items) upsert.run(item.accountId, item.username, item.displayName ?? null, machine.slice(0, 80), item.profileId, now);
  });
  return items.map(item => item.accountId);
}

export function listBrowserAccounts(): BrowserAccount[] {
  try {
    return withDatabase(db => (db.prepare('SELECT account_id, username, display_name, machine, profile_id, seen_at FROM browser_tiktok ORDER BY seen_at DESC')
      .all() as { account_id: string; username: string; display_name: string | null; machine: string; profile_id: string; seen_at: number }[])
      .map(row => ({ accountId: row.account_id, username: row.username, displayName: row.display_name ?? undefined, machine: row.machine, profileId: row.profile_id, seenAt: row.seen_at })));
  } catch { return []; }
}

export function browserAccount(accountId: string) {
  return listBrowserAccounts().find(item => item.accountId === accountId);
}

export const browserAccountFresh = (account: BrowserAccount | undefined, now = Date.now()) => !!account && now - account.seenAt <= BROWSER_SEEN_MS;
