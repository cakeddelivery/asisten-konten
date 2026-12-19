import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb } from './accounts';
import { seal, unseal } from './gemini';

// Characters made in Asiko, without opening Google Flow: a photo from the gallery or a picture Gemini makes from a
// prompt. Each character has a written LOOK (age, face, hair or hijab, clothes) that goes into every scene of the
// video, so the same person appears from the hook to the call to action. Photos are stored encrypted.

export type Gender = 'female' | 'male';
export type Character = { id: string; name: string; gender: Gender; look: string; source: 'upload' | 'gemini' | 'flow'; prompt: string; active: boolean; createdAt: number };
export const maxCharacters = 12;
export const maxImageBytes = 3_000_000;
// A picture Google Flow makes comes at full size (it is not resized on the PC), so it may be larger.
export const maxFlowImageBytes = 12_000_000;

function table<T>(work: (db: DatabaseSync) => T) {
  return withDb(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS asiko_character(id TEXT PRIMARY KEY, space TEXT NOT NULL, name TEXT NOT NULL, gender TEXT NOT NULL,
      look TEXT NOT NULL, source TEXT NOT NULL, prompt TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL, image BLOB NOT NULL,
      active INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS character_space ON asiko_character(space, created_at)`);
    // Characters belong to a business profile; rows from before profiles (NULL) belong to the first one, "main".
    try { db.exec('ALTER TABLE asiko_character ADD COLUMN profile_id TEXT'); } catch { /* already there */ }
    return work(db);
  });
}
const toCharacter = (row: Record<string, unknown>): Character => ({ id: String(row.id), name: String(row.name), gender: row.gender === 'male' ? 'male' : 'female',
  look: String(row.look), source: row.source === 'gemini' || row.source === 'flow' ? row.source : 'upload', prompt: String(row.prompt ?? ''), active: !!row.active, createdAt: Number(row.created_at) });

// Only real PNG, JPEG or WebP pictures are kept, whatever the browser says the file is.
export function imageType(bytes: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | undefined {
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
}
// A truncated upload has the right magic bytes but no ending marker; browsers render it as an empty grey box.
export function completeImage(bytes: Buffer) {
  const type = imageType(bytes); if (!type) return undefined;
  if (type === 'image/jpeg') return bytes.length > 4 && bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) > 2 ? type : undefined;
  if (type === 'image/png') return bytes.length > 12 && bytes.lastIndexOf('IEND') > 8 ? type : undefined;
  return bytes.length > 12 && bytes.readUInt32LE(4) + 8 === bytes.length ? type : undefined;
}
export const cleanName = (value: string) => value.replace(/[\u0000-\u001f<>"`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
export { cleanLook } from './ai-prompts';
import { cleanLook } from './ai-prompts';

const inProfile = "space=? AND COALESCE(profile_id, 'main')=?";
// Each business profile has its own characters and its own active one.
export function listCharacters(space: string, profile = 'main') {
  return table(db => (db.prepare(`SELECT id, name, gender, look, source, prompt, active, created_at FROM asiko_character WHERE ${inProfile} ORDER BY created_at DESC`).all(space, profile) as Record<string, unknown>[]).map(toCharacter));
}
export function activeCharacter(space: string, profile = 'main') {
  const row = table(db => db.prepare(`SELECT id, name, gender, look, source, prompt, active, created_at FROM asiko_character WHERE ${inProfile} AND active=1`).get(space, profile)) as Record<string, unknown> | undefined;
  return row ? toCharacter(row) : undefined;
}
export function characterImage(space: string, id: string) {
  const row = table(db => db.prepare('SELECT mime, image FROM asiko_character WHERE space=? AND id=?').get(space, id)) as { mime: string; image: Uint8Array } | undefined;
  try { return row ? { mime: row.mime, bytes: unseal(row.image) } : undefined; } catch { return undefined; }
}
export function addCharacter(space: string, input: { name: string; gender: Gender; look: string; source: 'upload' | 'gemini' | 'flow'; prompt?: string; image: Buffer; profile?: string }, now = Date.now()) {
  const profile = input.profile ?? 'main';
  const mime = completeImage(input.image);
  const name = cleanName(input.name), look = cleanLook(input.look);
  if (!mime || input.image.length > (input.source === 'flow' ? maxFlowImageBytes : maxImageBytes)) return { error: 'image' as const };
  if (!name) return { error: 'name' as const };
  if (look.length < 20) return { error: 'look' as const };
  return table(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const count = Number((db.prepare(`SELECT COUNT(*) AS n FROM asiko_character WHERE ${inProfile}`).get(space, profile) as { n: number }).n);
      if (count >= maxCharacters) { db.exec('ROLLBACK'); return { error: 'limit' as const }; }
      const id = randomUUID();
      // The first character becomes the active one, so it is used straight away.
      db.prepare('INSERT INTO asiko_character(id, space, name, gender, look, source, prompt, mime, image, active, created_at, profile_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, space, name, input.gender, look, input.source, (input.prompt ?? '').slice(0, 600), mime, seal(input.image), count === 0 ? 1 : 0, now, profile);
      db.exec('COMMIT');
      return { id };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  });
}

export function updateCharacter(space: string, id: string, change: { name?: string; look?: string; gender?: Gender; active?: boolean }) {
  return table(db => {
    const row = db.prepare("SELECT id, COALESCE(profile_id, 'main') AS profile FROM asiko_character WHERE space=? AND id=?").get(space, id) as { profile: string } | undefined;
    if (!row) return false;
    if (change.name !== undefined) { const name = cleanName(change.name); if (!name) return false; db.prepare('UPDATE asiko_character SET name=? WHERE id=?').run(name, id); }
    if (change.look !== undefined) { const look = cleanLook(change.look); if (look.length < 20) return false; db.prepare('UPDATE asiko_character SET look=? WHERE id=?').run(look, id); }
    if (change.gender) db.prepare('UPDATE asiko_character SET gender=? WHERE id=?').run(change.gender, id);
    if (change.active === true) { db.prepare(`UPDATE asiko_character SET active=0 WHERE ${inProfile}`).run(space, row.profile); db.prepare('UPDATE asiko_character SET active=1 WHERE id=?').run(id); }
    if (change.active === false) db.prepare('UPDATE asiko_character SET active=0 WHERE id=?').run(id);
    return true;
  });
}
export function deleteCharacter(space: string, id: string) {
  return table(db => Number(db.prepare('DELETE FROM asiko_character WHERE space=? AND id=?').run(space, id).changes) > 0);
}

export { portraitPrompt, lookPrompt } from './ai-prompts';
