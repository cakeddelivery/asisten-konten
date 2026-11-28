import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureScheduledConnectorJob, listConnectorJobs } from './connector-jobs';
import { notifyPush } from './push-notifications';
import { nextRecommendedSlot } from './domain';
import type { z } from 'zod';
import { workspaceSchema, type productionProfile } from './workspace-data';

type Profile = z.infer<typeof productionProfile>;

export function recommendedTimes(quantity: Profile['videosPerDay']) {
  return (quantity === 1 ? ['19:00'] : quantity === 3 ? ['09:00','15:00','19:00'] : quantity === 5 ? ['09:00','12:00','15:00','19:00','21:00'] : ['08:00','11:00','14:00','17:00','19:00','20:00','21:00','22:00','23:00','23:30']).slice(0, quantity);
}

export async function enqueueDailyProduction(profile: Profile, draftIds: string[], flowProfileIds: string[]) {
  if (!profile.enabled) return {created: 0, skipped: true};
  const ids = draftIds.slice(0, profile.videosPerDay);
  const jobs = ids.map((id, index) => ensureScheduledConnectorJob(id, Number(profile.duration), profile.resolution, flowProfileIds, Date.now() + index));
  if (!jobs.length) await notifyPush('Asiko membutuhkan konten', 'Buat atau aktifkan draft agar antrean produksi harian dapat berjalan.', 'production-empty');
  return {created: jobs.length, skipped: false, jobs};
}

// Reads the stored workspace (one encrypted row) without going through the browser.
function readWorkspace(): z.infer<typeof workspaceSchema> | undefined {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path) || !process.env.ASKO_STORAGE_KEY) return undefined;
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
    const row = db.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array } | undefined;
    if (!row?.payload) return undefined;
    const bytes = Buffer.from(row.payload);
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return workspaceSchema.parse(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')));
  } catch { return undefined; }
  finally { db.close(); }
}

// Every brief that has a posting time and an enabled production profile is put in the render queue by itself,
// once per draft, so the user never has to press "produce" for each video. Idempotent: a draft that already has a
// live job is left alone.
export function autoEnqueueScheduledDrafts(now = Date.now()) {
  const data = readWorkspace();
  if (!data) return { created: 0 };
  const queued = new Set(listConnectorJobs(500).filter(job => job.state !== 'failed').map(job => job.draftId));
  const profiles = data.productionProfiles ?? [];
  // Posting times already taken, so a moved draft never lands on top of another one.
  const taken = data.drafts.flatMap(draft => draft.scheduledAt ? [draft.scheduledAt] : []);
  let created = 0;
  for (const draft of data.drafts) {
    const profile = draft.tiktokAccountId
      ? profiles.find(item => item.accountId === draft.tiktokAccountId && item.enabled)
      : profiles.find(item => item.enabled);
    if (!profile) continue;
    if (!draft.scheduledAt) continue;
    if (queued.has(draft.id)) continue;
    // A post whose time has passed without a video is moved to the next recommended slot, so a render that was
    // late (PC off, Flow not ready) is made for the next slot instead of never being made at all.
    if (Date.parse(draft.scheduledAt) <= now) {
      const next = nextRecommendedSlot(now, profile.recommendedTimes, taken);
      if (!rescheduleDraft(draft.id, next)) continue;
      taken.push(next);
      draft.scheduledAt = next;
    }
    ensureScheduledConnectorJob(draft.id, Number(profile.duration), profile.resolution, [], Date.parse(draft.scheduledAt));
    created++;
  }
  return { created };
}

// Moves a draft that has no video yet onto a new posting time, in the stored workspace (one encrypted row).
function rescheduleDraft(draftId: string, scheduledAt: string) {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path) || !process.env.ASKO_STORAGE_KEY) return false;
  const db = new DatabaseSync(path);
  try {
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT version, payload FROM workspace WHERE id=1').get() as { version: number; payload: Uint8Array } | undefined;
    if (!row?.payload) { db.exec('ROLLBACK'); return false; }
    const bytes = Buffer.from(row.payload);
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const data = workspaceSchema.parse(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')));
    const draft = data.drafts.find(item => item.id === draftId);
    if (!draft) { db.exec('ROLLBACK'); return false; }
    draft.scheduledAt = scheduledAt;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(workspaceSchema.parse(data)), 'utf8'), cipher.final()]);
    const update = db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?')
      .run(Buffer.concat([iv, cipher.getAuthTag(), body]), row.version);
    if (update.changes !== 1) { db.exec('ROLLBACK'); return false; }
    db.exec('COMMIT');
    return true;
  } catch { try { db.exec('ROLLBACK'); } catch { /* nothing to roll back */ } return false; }
  finally { db.close(); }
}