import type { DatabaseSync } from 'node:sqlite';
import { withDb } from './accounts';

// Portraits of the AI team, made once by the super admin with Gemini and shown to every account.
function table<T>(work: (db: DatabaseSync) => T) {
  return withDb(db => {
    db.exec('CREATE TABLE IF NOT EXISTS agent_photo(name TEXT PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL, updated_at INTEGER NOT NULL)');
    return work(db);
  });
}
export function agentPhoto(name: string) {
  const row = table(db => db.prepare('SELECT mime, image, updated_at FROM agent_photo WHERE name=?').get(name)) as { mime: string; image: Uint8Array; updated_at: number } | undefined;
  return row ? { mime: row.mime, bytes: Buffer.from(row.image), updatedAt: Number(row.updated_at) } : undefined;
}
export function agentPhotoTimes() {
  return Object.fromEntries((table(db => db.prepare('SELECT name, updated_at FROM agent_photo').all()) as { name: string; updated_at: number }[]).map(row => [row.name, Number(row.updated_at)]));
}
export function storeAgentPhoto(name: string, mime: string, bytes: Buffer, now = Date.now()) {
  table(db => db.prepare('INSERT INTO agent_photo(name, mime, image, updated_at) VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET mime=excluded.mime, image=excluded.image, updated_at=excluded.updated_at')
    .run(name, mime, bytes, now));
  return now;
}
