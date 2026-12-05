import { mkdirSync, readdirSync, rmSync, statSync, statfsSync, existsSync, renameSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// DAILY DATABASE BACKUP. One SQLite file holds everything (workspace, tokens, photos, finished videos), so the server
// keeps a consistent copy of it every day: `VACUUM INTO` writes a complete snapshot while the app keeps running.
// The copies stay next to the data (ASKO_BACKUP_DIR, default <data folder>/../asko-backup/daily), the newest
// BACKUP_KEEP of them. Secrets inside stay encrypted with ASKO_STORAGE_KEY, which is never in a backup, so a copy
// can be pulled to the owner's PC (an off-server copy) without exposing tokens on its own.
export const BACKUP_KEEP = 7;
const NAME = /^asko-(\d{4}-\d{2}-\d{2})\.sqlite$/;

export function backupFolder() {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) return undefined;
  const chosen = process.env.ASKO_BACKUP_DIR;
  return chosen && isAbsolute(chosen) ? chosen : join(dirname(dirname(path)), 'asko-backup', 'daily');
}

// Makes today's copy once (by the server's UTC date) and removes the oldest beyond BACKUP_KEEP. Returns the file
// written, or undefined when today's copy already exists or there is no database.
export function backupDatabase(now = Date.now()) {
  const path = process.env.ASKO_DB_PATH;
  const folder = backupFolder();
  if (!path || !folder || !existsSync(/*turbopackIgnore: true*/ path)) return undefined;
  const day = new Date(now).toISOString().slice(0, 10);
  const file = join(/*turbopackIgnore: true*/ folder, `asko-${day}.sqlite`);
  if (existsSync(/*turbopackIgnore: true*/ file)) return undefined;
  mkdirSync(/*turbopackIgnore: true*/ folder, { recursive: true, mode: 0o700 });
  // Never fills the disk the app itself needs: a copy is made only with room for it twice over.
  const disk = statfsSync(/*turbopackIgnore: true*/ folder);
  if (disk.bavail * disk.bsize < 2 * statSync(/*turbopackIgnore: true*/ path).size) throw new Error('backup_no_space');
  const partial = file + '.partial';
  rmSync(/*turbopackIgnore: true*/ partial, { force: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=10000');
    db.prepare('VACUUM INTO ?').run(partial);
  } finally { db.close(); }
  // Renamed only once complete, so a copy cut off by a restart never looks like a good one.
  renameSync(/*turbopackIgnore: true*/ partial, file);
  const copies = readdirSync(/*turbopackIgnore: true*/ folder).filter(name => NAME.test(name)).sort();
  for (const old of copies.slice(0, Math.max(0, copies.length - BACKUP_KEEP))) rmSync(join(/*turbopackIgnore: true*/ folder, old), { force: true });
  return file;
}

// The newest copy and its age, for the dashboard's health check.
export function latestBackup() {
  const folder = backupFolder();
  if (!folder || !existsSync(/*turbopackIgnore: true*/ folder)) return undefined;
  const newest = readdirSync(/*turbopackIgnore: true*/ folder).filter(name => NAME.test(name)).sort().at(-1);
  if (!newest) return undefined;
  const file = join(/*turbopackIgnore: true*/ folder, newest);
  return { file, at: statSync(/*turbopackIgnore: true*/ file).mtimeMs, bytes: statSync(/*turbopackIgnore: true*/ file).size };
}
