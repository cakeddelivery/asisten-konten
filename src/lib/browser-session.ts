import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Legacy only. Cookie/session storage is disabled: login stays inside the
// connector Chrome profile on the owner's PC/VPS and Asiko never receives or
// stores Google/TikTok cookies or session IDs. The store/read/decrypt code
// was removed in the 2026-12-17 audit so one stray import cannot revive it;
// what remains lists metadata and purges rows an old extension stored.
// Payloads are never read back.
export type StoredSession = { id: string; kind: 'tiktok' | 'google'; account: string | null; createdAt: number };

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

export function listBrowserSessions(): StoredSession[] {
  try {
    return withDatabase(db => (db.prepare('SELECT id, kind, account, created_at FROM browser_session ORDER BY created_at DESC').all() as { id: string; kind: 'tiktok' | 'google'; account: string | null; created_at: number }[])
      .map(row => ({ id: row.id, kind: row.kind, account: row.account, createdAt: row.created_at })));
  } catch { return []; }
}

// Super admins can purge anything an old extension stored.
export function purgeBrowserSessions() {
  return withDatabase(db => Number(db.prepare('DELETE FROM browser_session').run().changes));
}
