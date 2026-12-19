import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb } from './accounts';
import { completeImage } from './characters';
import { cleanLook } from './ai-prompts';
import { seal, unseal } from './gemini';

// Photos kept on the Asiko server (encrypted), so they follow the account to any device:
// - product photos: up to 15 per product, the first one is the product's cover;
// - content backgrounds: reference backgrounds per business profile, with a written look; the active one
//   describes where every video of that profile is set.
export const MAX_PRODUCT_PHOTOS = 15;
export const MAX_BACKGROUNDS = 30;
export const MAX_MEDIA_BYTES = 3_000_000;
export type MediaItem = { id: string; kind: 'product' | 'background'; target: string; name: string; look: string; active: boolean; createdAt: number };

function table<T>(work: (db: DatabaseSync) => T) {
  return withDb(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS asiko_media(id TEXT PRIMARY KEY, space TEXT NOT NULL, profile_id TEXT NOT NULL, kind TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', look TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 0,
      mime TEXT NOT NULL, image BLOB NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS asiko_media_owner ON asiko_media(space, kind, target, created_at)`);
    return work(db);
  });
}
const columns = 'id, kind, target, name, look, active, created_at';
const toItem = (row: Record<string, unknown>): MediaItem => ({ id: String(row.id), kind: row.kind === 'background' ? 'background' : 'product', target: String(row.target),
  name: String(row.name), look: String(row.look), active: !!row.active, createdAt: Number(row.created_at) });

export function productPhotos(space: string, productId: string) {
  return table(db => (db.prepare(`SELECT ${columns} FROM asiko_media WHERE space=? AND kind='product' AND target=? ORDER BY created_at`).all(space, productId) as Record<string, unknown>[]).map(toItem));
}
// The first photo of every product: the cover used for video thumbnails.
export function productCovers(space: string) {
  const rows = table(db => db.prepare(`SELECT target, id FROM asiko_media m WHERE space=? AND kind='product' AND created_at=(SELECT MIN(created_at) FROM asiko_media WHERE space=m.space AND kind='product' AND target=m.target)`).all(space)) as { target: string; id: string }[];
  return Object.fromEntries(rows.map(row => [row.target, row.id]));
}
export function backgrounds(space: string, profile: string) {
  return table(db => (db.prepare(`SELECT ${columns} FROM asiko_media WHERE space=? AND kind='background' AND profile_id=? ORDER BY created_at DESC`).all(space, profile) as Record<string, unknown>[]).map(toItem));
}
export function activeBackground(space: string, profile: string) {
  const row = table(db => db.prepare(`SELECT ${columns} FROM asiko_media WHERE space=? AND kind='background' AND profile_id=? AND active=1`).get(space, profile)) as Record<string, unknown> | undefined;
  return row ? toItem(row) : undefined;
}
export function mediaImage(space: string, id: string) {
  const row = table(db => db.prepare('SELECT mime, image FROM asiko_media WHERE space=? AND id=?').get(space, id)) as { mime: string; image: Uint8Array } | undefined;
  if (!row) return undefined;
  try { const bytes = unseal(row.image); return completeImage(bytes) ? { mime: row.mime, bytes } : { mime: row.mime, bytes, unreadable: true as const }; }
  catch { return { mime: row.mime, bytes: Buffer.alloc(0), unreadable: true as const }; }
}

export function addMedia(space: string, input: { kind: 'product' | 'background'; profile: string; target?: string; name?: string; look?: string; image: Buffer }, now = Date.now()) {
  const mime = completeImage(input.image);
  if (!mime || input.image.length > MAX_MEDIA_BYTES) return { error: 'image' as const };
  const target = input.kind === 'product' ? (input.target ?? '') : '';
  if (input.kind === 'product' && !/^[0-9a-f-]{36}$/i.test(target)) return { error: 'product' as const };
  return table(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const counted = (input.kind === 'product'
        ? db.prepare("SELECT COUNT(*) AS n FROM asiko_media WHERE space=? AND kind='product' AND target=?").get(space, target)
        : db.prepare("SELECT COUNT(*) AS n FROM asiko_media WHERE space=? AND kind='background' AND profile_id=?").get(space, input.profile)) as { n: number };
      const count = Number(counted.n);
      if (count >= (input.kind === 'product' ? MAX_PRODUCT_PHOTOS : MAX_BACKGROUNDS)) { db.exec('ROLLBACK'); return { error: 'limit' as const }; }
      const id = randomUUID();
      // The first background of a profile is used straight away.
      db.prepare('INSERT INTO asiko_media(id, space, profile_id, kind, target, name, look, active, mime, image, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, space, input.profile, input.kind, target, (input.name ?? '').replace(/[\u0000-\u001f<>"`]/g, '').trim().slice(0, 80), cleanLook(input.look ?? ''),
          input.kind === 'background' && count === 0 ? 1 : 0, mime, seal(input.image), now);
      db.exec('COMMIT');
      return { id };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  });
}
export function updateBackground(space: string, id: string, change: { look?: string; name?: string; active?: boolean }) {
  return table(db => {
    const row = db.prepare("SELECT profile_id FROM asiko_media WHERE space=? AND id=? AND kind='background'").get(space, id) as { profile_id: string } | undefined;
    if (!row) return false;
    if (change.look !== undefined) db.prepare('UPDATE asiko_media SET look=? WHERE id=?').run(cleanLook(change.look), id);
    if (change.name !== undefined) db.prepare('UPDATE asiko_media SET name=? WHERE id=?').run(change.name.replace(/[\u0000-\u001f<>"`]/g, '').trim().slice(0, 80), id);
    if (change.active === true) { db.prepare("UPDATE asiko_media SET active=0 WHERE space=? AND kind='background' AND profile_id=?").run(space, row.profile_id); db.prepare('UPDATE asiko_media SET active=1 WHERE id=?').run(id); }
    if (change.active === false) db.prepare('UPDATE asiko_media SET active=0 WHERE id=?').run(id);
    return true;
  });
}
// THE PRODUCT'S COVER: its first photo, with the written look Asiko keeps for it (what the product looks like, for
// the video model). Used as the TikTok cover of its videos and to describe the product in Flow's prompt.
export function productCover(space: string, productId: string) {
  const row = table(db => db.prepare(`SELECT id, look FROM asiko_media WHERE space=? AND kind='product' AND target=? ORDER BY created_at LIMIT 1`).get(space, productId)) as { id: string; look: string } | undefined;
  return row ? { id: String(row.id), look: String(row.look ?? '') } : undefined;
}
export function setProductLook(space: string, id: string, look: string) {
  table(db => db.prepare("UPDATE asiko_media SET look=? WHERE space=? AND id=? AND kind='product'").run(cleanLook(look), space, id));
}
export function deleteMedia(space: string, id: string) {
  return table(db => Number(db.prepare('DELETE FROM asiko_media WHERE space=? AND id=?').run(space, id).changes) > 0);
}
// Removes a product's photos when the product itself is removed.
export function deleteProductPhotos(space: string, productId: string) {
  table(db => db.prepare("DELETE FROM asiko_media WHERE space=? AND kind='product' AND target=?").run(space, productId));
}
