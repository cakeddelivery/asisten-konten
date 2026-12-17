import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId, validUsername } from './browser-tiktok';

// Sessions handed over by the ASIKO Chrome extension (extension/popup.js): the TikTok session cookie and Google's
// sign-in cookies of the owner's own browser. They are the owner's logins, so they are stored encrypted (AES-256-GCM
// with ASKO_STORAGE_KEY, the same as the TikTok API tokens) and never returned again; only the public account names
// are. A TikTok session makes the account an account Asiko posts to through a connector's Chrome window
// (lib/browser-tiktok); the Google cookies can be loaded into a connector Chrome window on the owner's own machine,
// where Google accepts them.
export type StoredSession = { id: string; kind: 'tiktok' | 'google'; account: string | null; createdAt: number };

const key = () => Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex');

function encrypt(value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decryptSession(payload: Uint8Array): unknown {
  const bytes = Buffer.from(payload);
  const decipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
}

function withDatabase<T>(run: (db: DatabaseSync) => T) {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) throw new Error('Absolute database path required');
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS browser_session(id TEXT PRIMARY KEY, kind TEXT NOT NULL, account TEXT, payload BLOB NOT NULL, created_at INTEGER NOT NULL)`);
    return run(db);
  } finally { db.close(); }
}

// Stores one session handed over by the extension. `cookies`: [{ name, value, domain, path }] for Google.
// A TikTok session also becomes an account Asiko can post to (through a connector's Chrome window), under its
// username when the extension could read it, else under a name the server makes up ("extension").
export function storeBrowserSession(input: { kind: 'tiktok'; sessionid: string; handle?: string; name?: string }
  | { kind: 'google'; cookies: { name: string; value: string; domain: string; path: string }[] }, now = Date.now()): StoredSession {
  const id = 'ext-' + randomBytes(9).toString('hex');
  let account: string | null = null;
  if (input.kind === 'tiktok') {
    const username = validUsername(input.handle) ? input.handle!.replace(/^@/, '') : null;
    account = username ?? 'akun-extension-' + id.slice(4, 12);
  }
  withDatabase(db => db.prepare('INSERT INTO browser_session VALUES (?,?,?,?,?)').run(id, input.kind, account, encrypt({ ...input }), now));
  return { id, kind: input.kind, account, createdAt: now };
}

// The TikTok sessions become accounts Asiko posts to (lib/browser-tiktok), as a connector's own report does.
// Marked as machine "extension": no connector window is signed in there yet, so the account shows in the list but
// posts to it wait until a connector reports the same username from a Chrome window.
export function adoptExtensionTikTok(username: string) {
  if (!validUsername(username)) return false;
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) return false;
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS browser_tiktok(account_id TEXT PRIMARY KEY, username TEXT NOT NULL, display_name TEXT, machine TEXT NOT NULL, profile_id TEXT NOT NULL, seen_at INTEGER NOT NULL)');
    db.prepare(`INSERT INTO browser_tiktok(account_id,username,display_name,machine,profile_id,seen_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET username=excluded.username, machine=excluded.machine, profile_id=excluded.profile_id, seen_at=excluded.seen_at`)
      .run(browserAccountId(username), username.replace(/^@/, ''), null, 'extension', 'browser', Date.now());
    return true;
  } catch { return false; } finally { db.close(); }
}

export function listBrowserSessions(): StoredSession[] {
  try {
    return withDatabase(db => (db.prepare('SELECT id, kind, account, created_at FROM browser_session ORDER BY created_at DESC').all() as { id: string; kind: 'tiktok' | 'google'; account: string | null; created_at: number }[])
      .map(row => ({ id: row.id, kind: row.kind, account: row.account, createdAt: row.created_at })));
  } catch { return []; }
}

// The stored session itself, decrypted — for the owner's own connector to load into its Chrome window.
export function readBrowserSession(id: string) {
  return withDatabase(db => {
    const row = db.prepare('SELECT kind, payload FROM browser_session WHERE id=?').get(id) as { kind: 'tiktok' | 'google'; payload: Uint8Array } | undefined;
    return row ? { kind: row.kind, ...decryptSession(row.payload) as Record<string, unknown> } : undefined;
  });
}

export function deleteBrowserSession(id: string) {
  return withDatabase(db => db.prepare('DELETE FROM browser_session WHERE id=?').run(id).changes === 1);
}
// Legacy rows only: new cookie/session storage is disabled at the API boundary.
// Super admins can purge anything an old extension stored; payloads are never read back.
export function purgeBrowserSessions() {
  return withDatabase(db => Number(db.prepare('DELETE FROM browser_session').run().changes));
}
