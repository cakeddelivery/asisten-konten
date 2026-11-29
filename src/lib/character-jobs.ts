import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb } from './accounts';
import { addCharacter, cleanLook, imageType, maxFlowImageBytes, portraitPrompt, type Gender } from './characters';

// Characters drawn by Google Flow (Nano Banana) on the owner's PC, through the connector: images cost 0 Flow credits.
// The dashboard queues a job; the connector claims it, makes the picture in Flow and sends it back; the picture
// becomes a character of the business profile the job was made for.
export const CHARACTER_CLAIM_MS = 5 * 60_000;
export type CharacterJob = { id: string; name: string; gender: Gender; description: string; state: 'queued' | 'claimed' | 'done' | 'failed'; error: string | null; createdAt: number };

function table<T>(work: (db: DatabaseSync) => T) {
  return withDb(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS asiko_character_job(id TEXT PRIMARY KEY, space TEXT NOT NULL, profile_id TEXT NOT NULL, name TEXT NOT NULL,
      gender TEXT NOT NULL, description TEXT NOT NULL, prompt TEXT NOT NULL, state TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, claim_expires INTEGER)`);
    return work(db);
  });
}
const toJob = (row: Record<string, unknown>): CharacterJob => ({ id: String(row.id), name: String(row.name), gender: row.gender === 'male' ? 'male' : 'female',
  description: String(row.description), state: String(row.state) as CharacterJob['state'], error: (row.error as string | null) ?? null, createdAt: Number(row.created_at) });

export function queueCharacterJob(space: string, input: { profile: string; name: string; gender: Gender; description: string }, now = Date.now()) {
  const id = randomUUID();
  table(db => {
    // At most a few waiting at once per space, so a stuck PC does not pile up requests.
    const waiting = Number((db.prepare("SELECT COUNT(*) AS n FROM asiko_character_job WHERE space=? AND state IN ('queued','claimed')").get(space) as { n: number }).n);
    if (waiting >= 3) throw Object.assign(new Error('busy'), { code: 'busy' });
    db.prepare('INSERT INTO asiko_character_job(id, space, profile_id, name, gender, description, prompt, state, created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, space, input.profile, input.name.slice(0, 60), input.gender, input.description.slice(0, 600), portraitPrompt(input.gender, input.description), 'queued', now);
  });
  return id;
}

// The dashboard's view: the jobs of one profile from the last day.
export function listCharacterJobs(space: string, profile: string, now = Date.now()) {
  return table(db => (db.prepare('SELECT * FROM asiko_character_job WHERE space=? AND profile_id=? AND created_at>? ORDER BY created_at DESC LIMIT 10')
    .all(space, profile, now - 24 * 3600_000) as Record<string, unknown>[]).map(toJob));
}

// The connector takes the oldest waiting job (or one whose claim ran out).
export function claimCharacterJob(now = Date.now()) {
  const row = table(db => db.prepare(`UPDATE asiko_character_job SET state='claimed', claim_expires=? WHERE id=(SELECT id FROM asiko_character_job
    WHERE state='queued' OR (state='claimed' AND claim_expires<=?) ORDER BY created_at LIMIT 1) RETURNING id, prompt`).get(now + CHARACTER_CLAIM_MS, now)) as { id: string; prompt: string } | undefined;
  return row ? { id: row.id, prompt: row.prompt } : undefined;
}

export function failCharacterJob(id: string, code: string) {
  return table(db => db.prepare("UPDATE asiko_character_job SET state='failed', error=?, claim_expires=NULL WHERE id=? AND state='claimed'").run(code.slice(0, 120), id).changes === 1);
}

// The picture Flow made: saved as a character of the job's profile, with the description as its written look.
export function finishCharacterJob(id: string, image: Buffer) {
  const job = table(db => db.prepare("SELECT * FROM asiko_character_job WHERE id=? AND state='claimed'").get(id)) as Record<string, unknown> | undefined;
  if (!job) return { error: 'not_claimed' as const };
  if (!imageType(image) || image.length > maxFlowImageBytes) { failCharacterJob(id, 'flow_image_invalid'); return { error: 'image' as const }; }
  const gender: Gender = job.gender === 'male' ? 'male' : 'female';
  const look = cleanLook(`${gender === 'male' ? 'Indonesian man' : 'Indonesian woman'}, ${String(job.description)}`);
  const saved = addCharacter(String(job.space), { profile: String(job.profile_id), name: String(job.name), gender, look, source: 'flow', prompt: String(job.description), image });
  if ('error' in saved) { failCharacterJob(id, 'save_' + saved.error); return { error: saved.error }; }
  table(db => db.prepare("UPDATE asiko_character_job SET state='done', claim_expires=NULL WHERE id=?").run(id));
  return { id: saved.id };
}
