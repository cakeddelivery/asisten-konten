// STORYBOARD STORAGE + QUEUE: one row per scene still of a product draft.
// Stills are drawn in Flow by a connector (0 image credits, real product
// photo as reference), QC'd here against that photo, and the video render
// stays locked until the gate passes (lib/storyboard-scenes). A Flow failure
// falls back to the unique server composite from the real photo, with the
// provenance recorded either way — never silently claimed as Flow-made.
import { createDecipheriv, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildScenes } from '../../connector/flow-prompt.mjs';
import { productKind } from '../../connector/product-lexicon.mjs';
import { withDb } from './accounts';
import { imageType } from './characters';
import { overlayCoverHook, renderCoverArt } from './cover-art';
import { ADMIN_SPACE, browserMode, geminiConnected, geminiText, seal, unseal } from './gemini';
import { coverPhoto, productLook } from './product-look';
import { activeBackground } from './media';
import {
  classifyStoryboardVerdict, isUnverifiedQcReason, parseStoryboardVerdict, qcFixHint, storyboardGate,
  storyboardQcPrompt, storyboardScenePlans, STORYBOARD_QC_MAX_REGENERATIONS, STORYBOARD_QC_REVIVAL_ID,
  type SceneKey, type StoryboardMode,
} from './storyboard-scenes';
import { workspaceSchema } from './workspace-data';
import { OVERDUE_GRACE_MS } from './overdue-skip';

export type StoryboardScene = {
  id: string; draftId: string; profileId: string; key: SceneKey; part: string; sort: number;
  visual: string; line: string; hook: string | null; variant: number;
  state: 'queued' | 'claimed' | 'ready' | 'failed' | 'skipped';
  qc: 'pending' | 'pass' | 'fix' | 'unverified'; qcReason: string | null;
  owner: 'pending' | 'approved' | 'regenerate';
  source: 'flow' | 'server-fallback' | null;
  machine: string | null; release: number | null; briefVersion: string | null;
  error: string | null; attempts: number; qcAttempts: number; unverifiedAttempts: number; qcRevival: string | null; updatedAt: number; hasImage: boolean;
};

function table<T>(work: (db: DatabaseSync) => T) {
  return withDb(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS asiko_storyboard_scene(
      id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, profile_id TEXT NOT NULL, scene_key TEXT NOT NULL,
      part TEXT NOT NULL, sort INTEGER NOT NULL, visual TEXT NOT NULL DEFAULT '', line TEXT NOT NULL DEFAULT '',
      hook TEXT, prompt TEXT NOT NULL, variant INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'queued', qc TEXT NOT NULL DEFAULT 'pending', qc_reason TEXT,
      owner TEXT NOT NULL DEFAULT 'pending', source TEXT, machine TEXT, release INTEGER, brief_version TEXT,
      error TEXT, mime TEXT, image BLOB, lease_token TEXT, claim_expires INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      UNIQUE(draft_id, scene_key));
      CREATE INDEX IF NOT EXISTS asiko_storyboard_queue ON asiko_storyboard_scene(state, created_at)`);
    // Bounded automatic Flow retries before a scene falls back / owner decides.
    const cols = db.prepare('PRAGMA table_info(asiko_storyboard_scene)').all() as { name: string }[];
    if (!cols.some(col => col.name === 'attempts'))
      db.exec('ALTER TABLE asiko_storyboard_scene ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
    // QC regenerations have their own budget (see storyboard-scenes): old
    // rows exhausted under the shared attempts counter start at 0 here, so
    // a scene stuck "perlu keputusan pemilik" revives automatically.
    if (!cols.some(col => col.name === 'qc_attempts'))
      db.exec('ALTER TABLE asiko_storyboard_scene ADD COLUMN qc_attempts INTEGER NOT NULL DEFAULT 0');
    if (!cols.some(col => col.name === 'due_at'))
      db.exec('ALTER TABLE asiko_storyboard_scene ADD COLUMN due_at INTEGER');
    if (!cols.some(col => col.name === 'unverified_attempts'))
      db.exec('ALTER TABLE asiko_storyboard_scene ADD COLUMN unverified_attempts INTEGER NOT NULL DEFAULT 0');
    // One bounded revival per QC-criteria fix (see STORYBOARD_QC_REVIVAL_ID):
    // scenes exhausted under the old criteria redraw once under the new
    // framing/QC, then the normal budget/escalation applies again.
    if (!cols.some(col => col.name === 'qc_revival'))
      db.exec('ALTER TABLE asiko_storyboard_scene ADD COLUMN qc_revival TEXT');
    return work(db);
  });
}

type Row = Record<string, unknown>;
const toScene = (row: Row): StoryboardScene => ({
  id: String(row.id), draftId: String(row.draft_id), profileId: String(row.profile_id),
  key: String(row.scene_key) as SceneKey, part: String(row.part), sort: Number(row.sort),
  visual: String(row.visual ?? ''), line: String(row.line ?? ''),
  hook: row.hook ? String(row.hook) : null, variant: Number(row.variant ?? 0),
  state: String(row.state) as StoryboardScene['state'],
  qc: String(row.qc) as StoryboardScene['qc'], qcReason: row.qc_reason ? String(row.qc_reason) : null,
  owner: String(row.owner) as StoryboardScene['owner'],
  source: row.source ? String(row.source) as StoryboardScene['source'] : null,
  machine: row.machine ? String(row.machine) : null,
  release: row.release === null || row.release === undefined ? null : Number(row.release),
  briefVersion: row.brief_version ? String(row.brief_version) : null,
  error: row.error ? String(row.error) : null, attempts: Number(row.attempts ?? 0),
  qcAttempts: Number(row.qc_attempts ?? 0), unverifiedAttempts: Number(row.unverified_attempts ?? 0),
  qcRevival: row.qc_revival ? String(row.qc_revival) : null, updatedAt: Number(row.updated_at),
  hasImage: !!row.has_image,
});
const COLUMNS = `id, draft_id, profile_id, scene_key, part, sort, visual, line, hook, variant, state, qc,
  qc_reason, owner, source, machine, release, brief_version, error, attempts, qc_attempts, unverified_attempts, qc_revival, updated_at, (image IS NOT NULL) AS has_image`;

// The stored workspace draft + its production profile, read directly (the
// scheduler and claim route need this without importing the deliver module).
function readDraftContext(draftId: string) {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path) || !process.env.ASKO_STORAGE_KEY) return undefined;
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array } | undefined;
    if (!row?.payload) return undefined;
    const bytes = Buffer.from(row.payload);
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY, 'hex'), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const data = workspaceSchema.parse(JSON.parse(Buffer.concat(
      [decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')));
    const draft = data.drafts.find(item => item.id === draftId);
    if (!draft) return undefined;
    const profileId = draft.profileId ?? 'main';
    // The enabled profile for this draft's account decides the mode; a
    // stale/disabled duplicate earlier in the list must not turn an auto
    // draft into an owner-waiting one.
    const profiles = data.productionProfiles ?? [];
    const production = profiles.find(item => item.enabled && draft.tiktokAccountId
        && item.accountId === draft.tiktokAccountId)
      ?? profiles.find(item => item.enabled && item.businessProfileId === profileId)
      ?? profiles.find(item => item.businessProfileId === profileId || item.accountId === draft.tiktokAccountId);
    const business = (data.profiles ?? []).find(item => item.id === profileId);
    return { draft, profileId, production, voice: business?.voice === 'male' ? 'male' as const : 'female' as const,
      category: draft.product?.category || business?.category };
  } catch { return undefined; } finally { db.close(); }
}

export function storyboardModeForDraft(draftId: string): StoryboardMode {
  return readDraftContext(draftId)?.production?.storyboardMode ?? 'auto';
}

/** Does this draft need a storyboard at all? Product drafts with a real
 * product photo do; service/food drafts keep their existing flow. */
export function storyboardApplies(draftId: string): boolean {
  const context = readDraftContext(draftId);
  if (!context?.draft.product) return false;
  if (context.draft.brief.persona === 'UMKM_OFFLINE') return false;
  return !!coverPhoto(context.draft.product.id);
}

/** Create (or refresh prompts of) the scene rows for a draft. Idempotent:
 * ready/approved scenes are never reset by a re-ensure. */
export function ensureStoryboard(draftId: string, now = Date.now()): StoryboardScene[] {
  const context = readDraftContext(draftId);
  if (!context?.draft.product || !storyboardApplies(draftId)) return storyboardScenes(draftId);
  const { draft, profileId } = context;
  const duration = Number(context.production?.duration ?? draft.brief.duration) || 15;
  const brief = {
    title: draft.brief.title, goal: draft.brief.goal, audience: draft.brief.audience,
    tone: draft.brief.tone, persona: draft.brief.persona, restrictions: draft.brief.restrictions,
    cta: draft.brief.cta, voice: context.voice, category: context.category,
    seed: `${profileId}|${draft.scheduledAt ?? ''}|${draftId}`,
    kind: productKind({ persona: draft.brief.persona, category: context.category,
      name: draft.product!.name, knowledge: draft.product!.knowledge }),
    product: { name: draft.product!.name, knowledge: draft.product!.knowledge,
      category: draft.product!.category, photo: true,
      ...(productLook(draft.product!.id) ? { look: productLook(draft.product!.id) } : {}) },
    direction: draft.direction,
    ...(context.production?.greeting ? { greeting: context.production.greeting } : {}),
    ...(context.production?.commentAsk === false ? { commentAsk: false } : {}),
  };
  const plan = buildScenes(brief, { duration, resolution: '360p', voice: context.voice });
  const background = activeBackground(ADMIN_SPACE, profileId);
  const plans = storyboardScenePlans({
    seed: brief.seed, productName: draft.product!.name, title: draft.brief.title,
    caption: draft.caption, goal: draft.brief.goal, rows: plan.storyboard ?? [],
    backgroundLook: background?.look || background?.name, knowledge: draft.product!.knowledge,
  });
  return table(db => {
    // Insert-only: re-ensuring on every scheduler/claim poll must not churn
    // rows, timestamps or a ready scene's prompt. Regenerate is explicit.
    const dueAt = draft.scheduledAt ? Date.parse(draft.scheduledAt) : null;
    const insert = db.prepare(`INSERT OR IGNORE INTO asiko_storyboard_scene
      (id, draft_id, profile_id, scene_key, part, sort, visual, line, hook, prompt, created_at, updated_at, due_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const scene of plans)
      insert.run(randomUUID(), draftId, profileId, scene.key, scene.part, scene.sort,
        scene.visual, scene.line, scene.hook ?? null, scene.prompt, now, now, dueAt);
    if (dueAt) db.prepare('UPDATE asiko_storyboard_scene SET due_at=? WHERE draft_id=?').run(dueAt, draftId);
    return (db.prepare(`SELECT ${COLUMNS} FROM asiko_storyboard_scene WHERE draft_id=? ORDER BY sort`)
      .all(draftId) as Row[]).map(toScene);
  });
}

export function storyboardScenes(draftId: string): StoryboardScene[] {
  try {
    return table(db => (db.prepare(`SELECT ${COLUMNS} FROM asiko_storyboard_scene WHERE draft_id=? ORDER BY sort`)
      .all(draftId) as Row[]).map(toScene));
  } catch { return []; }
}

export function storyboardSceneImage(id: string) {
  try {
    return table(db => {
      const row = db.prepare('SELECT mime, image FROM asiko_storyboard_scene WHERE id=?').get(id) as
        { mime: string; image: Uint8Array } | undefined;
      return row?.image ? { mime: row.mime, bytes: unseal(row.image) } : undefined;
    });
  } catch { return undefined; }
}

/** The approved/ready Flow thumbnail of a draft, for the TikTok cover. */
export function storyboardThumbnail(draftId: string) {
  const scene = storyboardScenes(draftId).find(item => item.key === 'thumbnail');
  if (!scene?.hasImage || scene.state !== 'ready') return undefined;
  if (scene.qc !== 'pass' && scene.owner !== 'approved') return undefined;
  const image = storyboardSceneImage(scene.id);
  return image ? { ...image, source: scene.source, machine: scene.machine,
    release: scene.release, briefVersion: scene.briefVersion, hook: scene.hook } : undefined;
}

/** The approved hook still as Flow's first frame (image-to-video, adopsi
 * KOCu): only a ready still that passed QC or the owner approved. */
export function storyboardFirstFrame(draftId: string) {
  const scene = storyboardScenes(draftId).find(item => item.key === 'hook');
  if (!scene?.hasImage || scene.state !== 'ready') return undefined;
  if (scene.qc !== 'pass' && scene.owner !== 'approved') return undefined;
  const image = storyboardSceneImage(scene.id);
  return image ? { ...image, source: scene.source } : undefined;
}

/** Gate for spending Flow video credits on this draft. Ensures the scenes
 * exist first so a connector can start drawing them right away. */
export function skipOverdueStoryboardScenes(now = Date.now()): number {
  try { return table(db => Number(db.prepare(`UPDATE asiko_storyboard_scene
    SET state='skipped', error='skipped_overdue', lease_token=<redacted>, claim_expires=NULL, updated_at=?
    WHERE due_at IS NOT NULL AND due_at<? AND state IN ('queued','failed')`).run(now, now - OVERDUE_GRACE_MS).changes)); }
  catch { return 0; }
}
export function reviveSkippedStoryboardScenes(draftId: string, dueAt: number, now = Date.now()): number {
  try { return table(db => Number(db.prepare(`UPDATE asiko_storyboard_scene
    SET state='queued', due_at=?, error=NULL, lease_token=<redacted>, claim_expires=NULL, updated_at=?
    WHERE draft_id=? AND state='skipped'`).run(dueAt, now, draftId).changes)); }
  catch { return 0; }
}
export function storyboardGateForDraft(draftId: string) {
  const context = readDraftContext(draftId);
  const due = context?.draft.scheduledAt ? Date.parse(context.draft.scheduledAt) : NaN;
  if (Number.isFinite(due) && due < Date.now() - OVERDUE_GRACE_MS) {
    skipOverdueStoryboardScenes();
    return { ok: false as const, code: 'skipped_overdue', detail: 'slot terlewat dilewati otomatis; hanya retry manual owner yang menghidupkan lagi' };
  }
  if (!storyboardApplies(draftId)) return { ok: true as const };
  const mode = storyboardModeForDraft(draftId);
  if (mode === 'off') return { ok: true as const };
  ensureStoryboard(draftId);
  // The system is the QC loop in every mode except off (owner mode only
  // adds the final approval after QC passes): scenes sitting in QC fix —
  // including old rows stuck "perlu keputusan pemilik" under the shared
  // attempts counter — are redrawn automatically with the QC reason in
  // the prompt, and unverified stills are QC'd again, instead of waiting
  // for the owner.
  autoRetryBlockingStoryboardScenes(draftId);
  return storyboardGate(storyboardScenes(draftId), mode);
}

export const STORYBOARD_UNVERIFIED_MAX = 6;
/** Independent storyboard sweep (2026-12-20): QC/retry must move even
 * when no dashboard is read and the draft already has a render job.
 * Bounded per call; never approves a differing product. */
export function sweepBlockingStoryboards(limit = 32, now = Date.now()): number {
  let drafts: string[] = [];
  try {
    // Anti-poison: a draft whose only blocking scenes are QC-fix with the
    // regeneration budget exhausted is an owner escalation, not sweep
    // work — it must not occupy the oldest slots forever and starve
    // every later draft (4 Mukena never entered the sweep, 2026-12-20).
    drafts = table(db => (db.prepare(`SELECT draft_id, MIN(updated_at) AS oldest FROM asiko_storyboard_scene
      WHERE (due_at IS NULL OR due_at>=?) AND NOT (owner='approved' AND COALESCE(source,'')<>'server-fallback')
        AND ((state='failed' AND updated_at<=?) OR owner='regenerate'
        OR (state='ready' AND updated_at<=? AND (qc IN ('pending','unverified')
          OR (qc='fix' AND (COALESCE(qc_attempts,0) < ${STORYBOARD_QC_MAX_REGENERATIONS} OR COALESCE(qc_revival,'')<>'${STORYBOARD_QC_REVIVAL_ID}')))))
      GROUP BY draft_id ORDER BY COALESCE(MIN(due_at), 9223372036854775807), oldest LIMIT ?`).all(now - OVERDUE_GRACE_MS, now - 5 * 60_000, now - 2 * 60_000, limit) as { draft_id: string }[])
      .map(row => String(row.draft_id)));
  } catch (error) {
    console.error('AsKO storyboard sweep gagal membaca antrean', error instanceof Error ? error.message : error);
    return 0;
  }
  let moved = 0;
  for (const draftId of drafts) {
    try {
      ensureStoryboard(draftId, now);
      moved += autoRetryBlockingStoryboardScenes(draftId, now);
    } catch (error) {
      console.error('AsKO storyboard sweep gagal untuk draft', draftId, error instanceof Error ? error.message : error);
    }
  }
  return moved;
}

/** System QC loop: a ready scene QC proved wrong (product differs from the
 * photo / glitch) is regenerated automatically with the QC reason in the
 * prompt, bounded by STORYBOARD_QC_MAX_REGENERATIONS regenerations — a
 * budget separate from Flow drawing failures, so Flow trouble or an old
 * exhausted row never eats it. Only when that budget is exhausted does the
 * scene stay QC-fix and escalate to the owner; a differing product is
 * never approved by the system. An unverified still (Gemini unavailable /
 * verdict unclear) is not proof of anything: the SAME still is QC'd again
 * automatically (throttled), never redrawn and never escalated as a
 * product mismatch. Fallback composites are redrawn in Flow too. */
export function autoRetryBlockingStoryboardScenes(draftId: string, now = Date.now()) {
  skipOverdueStoryboardScenes(now);
  let count = 0;
  for (const scene of storyboardScenes(draftId)) {
    if (scene.state === 'skipped') continue;
    // A fallback composite approved by override is NOT a QC pass: keep
    // redrawing it in Flow automatically (bounded by the QC budget)
    // instead of letting the same product photo pass as every scene.
    if (scene.owner === 'approved' && scene.source !== 'server-fallback') continue;
    // Dead states recover by themselves: a failed scene (fallback/photo
    // trouble) requeues after a cooldown, and a ready still whose QC never
    // ran (process died between store and QC) is QC'd again.
    if (scene.state === 'failed') {
      if (now - scene.updatedAt < 5 * 60_000) continue; // 2026-12-20: 30m stranded 4 Mukena; 5m still bounds Flow hammering
      if (regenerateStoryboardScene(scene.id, now, true,
        scene.qcReason ?? 'gambar scene sebelumnya gagal dibuat; buat ulang persis foto produk')) count++;
      continue;
    }
    if (scene.owner === 'regenerate' && scene.state === 'ready') {
      if (regenerateStoryboardScene(scene.id, now, true, scene.qcReason ?? undefined)) count++;
      continue;
    }
    if (scene.state !== 'ready') continue;
    if (scene.qc === 'pending') {
      if (now - scene.updatedAt < 2 * 60_000) continue;
      table(db => db.prepare('UPDATE asiko_storyboard_scene SET updated_at=? WHERE id=?').run(now, scene.id));
      void runStoryboardQc(scene.id).catch(() => undefined);
      count++;
      continue;
    }
    if (scene.qc !== 'fix' && scene.qc !== 'unverified') continue;
    // Budget exhausted under the old Hook framing/QC contradiction (incl.
    // legacy "fix" rows whose reason is really unverified/too-small):
    // redraw once under the fixed criteria, bounded by the revival id,
    // instead of every future slot waiting on the owner forever. After
    // this revival the normal 3x budget and escalation apply again; a
    // differing product is still never approved.
    if (scene.qcAttempts >= STORYBOARD_QC_MAX_REGENERATIONS) {
      if (scene.qcRevival === STORYBOARD_QC_REVIVAL_ID) continue; // retry habis: eskalasi pemilik
      const reason = scene.qcReason ?? 'produk beda dengan foto';
      if (regenerateStoryboardScene(scene.id, now, true, reason)) {
        table(db => db.prepare('UPDATE asiko_storyboard_scene SET qc_attempts=0, qc_revival=?, error=? WHERE id=?')
          .run(STORYBOARD_QC_REVIVAL_ID, 'qc:revived', scene.id));
        count++;
      }
      continue;
    }
    // Legacy rows: "fix" whose only reason is that QC could not verify.
    if (scene.qc === 'fix' && scene.source !== 'server-fallback' && isUnverifiedQcReason(scene.qcReason)) {
      table(db => db.prepare(`UPDATE asiko_storyboard_scene SET qc='unverified', updated_at=? WHERE id=?`)
        .run(now, scene.id));
      scene.qc = 'unverified';
    }
    if (scene.qc === 'unverified') {
      // Re-QC the same still, throttled so gate polls cannot spin Gemini;
      // touching updated_at first claims this round. Bounded: after
      // STORYBOARD_UNVERIFIED_MAX re-QCs the still is redrawn with a QC
      // fix prompt (bounded by the QC budget) instead of looping
      // unverified forever when Gemini is in browser mode/unavailable —
      // a differing product is still never approved.
      if (now - scene.updatedAt < 2 * 60_000) continue;
      if (scene.unverifiedAttempts >= STORYBOARD_UNVERIFIED_MAX
        && scene.qcAttempts < STORYBOARD_QC_MAX_REGENERATIONS) {
        if (regenerateStoryboardScene(scene.id, now, scene.source === 'server-fallback',
          `QC tidak bisa memverifikasi still sebelumnya (${scene.qcReason ?? 'tidak terverifikasi'}); buat ulang persis foto produk`)) {
          table(db => db.prepare('UPDATE asiko_storyboard_scene SET qc_attempts=?, unverified_attempts=0, error=? WHERE id=?')
            .run(scene.qcAttempts + 1, 'qc:unverified_redraw', scene.id));
          count++;
        }
        continue;
      }
      table(db => db.prepare('UPDATE asiko_storyboard_scene SET updated_at=?, unverified_attempts=COALESCE(unverified_attempts,0)+1 WHERE id=?').run(now, scene.id));
      void runStoryboardQc(scene.id).catch(() => undefined);
      count++;
      continue;
    }
    const reason = scene.qcReason ?? 'produk beda dengan foto';
    // A fallback composite gets a fresh Flow drawing budget per QC cycle;
    // a Flow still keeps its drawing attempts (only QC budget is spent).
    if (regenerateStoryboardScene(scene.id, now, scene.source === 'server-fallback', reason)) {
      table(db => db.prepare('UPDATE asiko_storyboard_scene SET qc_attempts=?, error=? WHERE id=?')
        .run(scene.qcAttempts + 1, `qc:fix`, scene.id));
      count++;
    }
  }
  return count;
}

// --- Connector queue (same lease shape as character pictures) ---

export function claimStoryboardScene(machine?: string, now = Date.now()) {
  skipOverdueStoryboardScenes(now);
  return table(db => {
    const row = db.prepare(`UPDATE asiko_storyboard_scene
      SET state='claimed', machine=?, claim_expires=?, lease_token=?, updated_at=?
      WHERE id=(SELECT id FROM asiko_storyboard_scene
        WHERE (due_at IS NULL OR due_at>=?) AND ((state='queued' AND (claim_expires IS NULL OR claim_expires<?))
        OR (state='claimed' AND claim_expires<?))
        ORDER BY EXISTS(SELECT 1 FROM asiko_storyboard_scene blocked
            WHERE blocked.draft_id=asiko_storyboard_scene.draft_id AND blocked.state='ready'
              AND blocked.qc='fix' AND COALESCE(blocked.qc_attempts,0)>=${STORYBOARD_QC_MAX_REGENERATIONS}
              AND COALESCE(blocked.qc_revival,'')='${STORYBOARD_QC_REVIVAL_ID}'),
          COALESCE(due_at, 9223372036854775807), sort, attempts, created_at LIMIT 1)
      RETURNING id, draft_id, scene_key, prompt, hook, lease_token`).get(
      machine ?? null, now + 10 * 60_000, randomUUID(), now, now - OVERDUE_GRACE_MS, now, now) as Row | undefined;
    return row ? { id: String(row.id), draftId: String(row.draft_id), key: String(row.scene_key),
      prompt: String(row.prompt), hook: row.hook ? String(row.hook) : undefined,
      leaseToken: String(row.lease_token) } : undefined;
  });
}

export function storyboardSceneLeaseOk(id: string, leaseToken: string | null | undefined, now = Date.now()) {
  return table(db => {
    const row = db.prepare(`SELECT draft_id FROM asiko_storyboard_scene
      WHERE id=? AND state='claimed' AND lease_token=? AND claim_expires>?`).get(id, leaseToken ?? '', now) as
      { draft_id: string } | undefined;
    return row?.draft_id;
  });
}

export function heartbeatStoryboardScene(id: string, leaseToken: string | null | undefined, now = Date.now()) {
  return table(db => Number(db.prepare(`UPDATE asiko_storyboard_scene SET claim_expires=?, updated_at=?
    WHERE id=? AND state='claimed' AND lease_token=? AND claim_expires>?`).run(now + 10 * 60_000, now, id, leaseToken ?? '', now).changes) > 0);
}

async function storeSceneImage(id: string, image: { bytes: Buffer; mime: string },
  source: 'flow' | 'server-fallback', provenance: { machine?: string; release?: number; briefVersion?: string },
  now = Date.now()) {
  table(db => db.prepare(`UPDATE asiko_storyboard_scene SET state='ready', source=?, mime=?, image=?,
      machine=COALESCE(?, machine), release=?, brief_version=?, error=NULL,
      qc='pending', qc_reason=NULL, lease_token=NULL, claim_expires=NULL, updated_at=?
    WHERE id=?`).run(source, image.mime, seal(image.bytes), provenance.machine ?? null,
    provenance.release ?? null, provenance.briefVersion ?? null, now, id));
}

/** A Flow-drawn still arrived: thumbnail hook text is composited server-side
 * into the safe zone, then the still is QC'd against the real product photo. */
export async function finishStoryboardScene(id: string, bytes: Buffer,
  leaseToken: string | null | undefined,
  provenance: { machine?: string; release?: number; briefVersion?: string } = {}) {
  const mime = imageType(bytes);
  if (!mime || bytes.length > 12_000_000) return { error: 'image' as const };
  const scene = table(db => db.prepare(`SELECT ${COLUMNS}, hook FROM asiko_storyboard_scene
    WHERE id=? AND state='claimed' AND lease_token=? AND claim_expires>?`).get(id, leaseToken ?? '', Date.now()) as Row | undefined);
  if (!scene) return { error: 'lease_lost' as const };
  let image: { bytes: Buffer; mime: string } = { bytes, mime };
  if (scene.scene_key === 'thumbnail' && scene.hook) {
    try {
      image = await overlayCoverHook(image, { seed: `${scene.draft_id}|thumbnail|${scene.variant}`, hook: String(scene.hook) });
    } catch { return { error: 'thumbnail_overlay_failed' as const }; }
  }
  await storeSceneImage(id, image, 'flow', provenance);
  await runStoryboardQc(id);
  return { id };
}

/** Flow could not draw this scene: fall back to the unique server composite
 * from the real product photo (provenance says so), then QC it the same way. */
export async function fallbackStoryboardScene(id: string, code: string) {
  const scene = table(db => db.prepare(`SELECT ${COLUMNS} FROM asiko_storyboard_scene WHERE id=?`).get(id) as Row | undefined);
  if (!scene) return { error: 'not_found' as const };
  const context = readDraftContext(String(scene.draft_id));
  const photo = context?.draft.product ? coverPhoto(context.draft.product.id) : undefined;
  if (!photo || !context?.draft.product) {
    table(db => db.prepare(`UPDATE asiko_storyboard_scene SET state='failed', error=?, lease_token=NULL,
      claim_expires=NULL, updated_at=? WHERE id=?`).run(code.slice(0, 60), Date.now(), id));
    return { error: 'no_product_photo' as const };
  }
  try {
    const cover = await renderCoverArt(photo, {
      seed: `${scene.draft_id}|${scene.scene_key}|${scene.variant}`,
      title: context.draft.brief.title, caption: context.draft.caption, goal: context.draft.brief.goal,
    });
    await storeSceneImage(id, cover, 'server-fallback', {});
    // The composite is the SAME product photo for every scene: it can never
    // pass as this scene's shot. Mark QC fix with the Flow failure reason;
    // only the owner may approve it after seeing it, or regenerate.
    table(db => db.prepare(`UPDATE asiko_storyboard_scene SET error=?, qc='fix', qc_reason=? WHERE id=?`)
      .run(`flow:${code.slice(0, 40)}`,
        `Fallback foto produk yang sama untuk semua scene, bukan shot ${String(scene.part)}; Flow gagal (${code.slice(0, 40)}) sesudah percobaan otomatis. Regenerate scene; fallback/produk beda tidak pernah bisa disetujui masuk render.`, id));
    return { id, fallback: true as const };
  } catch {
    table(db => db.prepare(`UPDATE asiko_storyboard_scene SET state='failed', error=?, lease_token=NULL,
      claim_expires=NULL, updated_at=? WHERE id=?`).run(code.slice(0, 60), Date.now(), id));
    return { error: 'fallback_failed' as const };
  }
}

export const STORYBOARD_MAX_ATTEMPTS = 3;
// Infrastructure failures (no Flow account ready, balance unreadable,
// machine held) say nothing about this scene: they must not consume the
// drawing budget or trigger the fallback composite. Three no_profile
// fails during an account lockout used to exhaust a scene in minutes and
// lock the render gate until the owner intervened (2026-12-18 Sepatu/Gamis).
export const STORYBOARD_INFRA_CODES = new Set(['no_profile', 'flow_balance_wait',
  'flow_not_ready', 'insufficient_credits', 'resource_held', 'chrome_not_started',
  'chrome_unreachable', 'flow_unreachable', 'not_ready_to_render',
  // Platform/machine trouble says nothing about this scene either: usage
  // limit, Flow UI changed, host/timeout/queue, disk, a price quote above
  // the 0-credit cap. These requeue with a delay instead of burning the
  // drawing budget toward a terminal fallback.
  // NOT here (audit 2026-12-21): the generic storyboard_failed and
  // storyboard_finish_failed. Unknown drawing/finish failures consume
  // attempts, so after STORYBOARD_MAX_ATTEMPTS the scene lands in the
  // server-fallback composite marked QC fix — visible and bounded —
  // instead of requeueing every 2 minutes forever (Mukena 20.00 loop).
  // The fallback is never auto-approved (approveStoryboardScene/Draft).
  'flow_usage_limit', 'flow_ui_changed', 'flow_page_changed', 'flow_host_unavailable',
  'flow_render_timeout', 'flow_queue_failed', 'disk_free_low', 'flow_quote_exceeded',
  'product_reference_unavailable',
  'chrome_not_found', 'cdp_unreachable', 'rate_limited', 'busy']);
export async function failStoryboardScene(id: string, code: string, leaseToken: string | null | undefined) {
  const scene = table(db => db.prepare(`SELECT ${COLUMNS} FROM asiko_storyboard_scene
    WHERE id=? AND state='claimed' AND lease_token=? AND claim_expires>?`).get(id, leaseToken ?? '', Date.now()) as Row | undefined);
  if (!scene) return { error: 'lease_lost' as const };
  if (STORYBOARD_INFRA_CODES.has(code)) {
    // Requeue with a 2-minute not-before (claim_expires doubles as the
    // gate), attempts untouched: the scene draws when an account recovers.
    table(db => db.prepare(`UPDATE asiko_storyboard_scene SET state='queued', error=?,
      lease_token=NULL, claim_expires=?, updated_at=? WHERE id=?`)
      .run(`infra:${code.slice(0, 40)}`, Date.now() + 2 * 60_000, Date.now(), id));
    return { id, retry: true as const, attempts: Number(scene.attempts ?? 0), infra: true as const,
      machine: scene.machine ? String(scene.machine) : undefined };
  }
  const attempts = Number(scene.attempts ?? 0) + 1;
  table(db => db.prepare('UPDATE asiko_storyboard_scene SET attempts=? WHERE id=?').run(attempts, id));
  // Retry in Flow first (new variant = new background/pose/composition),
  // bounded, before any fallback or owner decision is asked.
  if (attempts < STORYBOARD_MAX_ATTEMPTS && regenerateStoryboardScene(id, Date.now(), false)) {
    table(db => db.prepare('UPDATE asiko_storyboard_scene SET attempts=?, error=? WHERE id=?')
      .run(attempts, `flow:${code.slice(0, 40)}`, id));
    return { id, retry: true as const, attempts, machine: scene.machine ? String(scene.machine) : undefined };
  }
  return fallbackStoryboardScene(id, code);
}

/** QC one ready still against the real product photo (Gemini vision).
 * Unavailable Gemini marks the scene unverified — the gate stays locked
 * until QC passes or the owner approves; credits are never spent blind. */
export async function runStoryboardQc(id: string, ask?: (request: {
  system: string; prompt: string; images: { mimeType: string; data: Buffer }[];
}) => Promise<string>) {
  const scene = table(db => db.prepare(`SELECT ${COLUMNS} FROM asiko_storyboard_scene WHERE id=?`).get(id) as Row | undefined);
  if (!scene || scene.state !== 'ready') return { qc: 'pending' as const };
  if (scene.source === 'server-fallback') {
    table(db => db.prepare(`UPDATE asiko_storyboard_scene SET qc='fix',
      qc_reason=COALESCE(qc_reason, 'Fallback foto produk sama, bukan shot scene ini'), updated_at=? WHERE id=?`)
      .run(Date.now(), id));
    return { qc: 'fix' as const };
  }
  const context = readDraftContext(String(scene.draft_id));
  const photo = context?.draft.product ? coverPhoto(context.draft.product.id) : undefined;
  const image = storyboardSceneImage(id);
  const write = ask ?? (geminiConnected(ADMIN_SPACE) && !browserMode(ADMIN_SPACE)
    ? async (request: { system: string; prompt: string; images: { mimeType: string; data: Buffer }[] }) =>
      (await geminiText(ADMIN_SPACE, { ...request, json: true, temperature: 0 })).text
    : undefined);
  if (!photo || !image || !context?.draft.product || !write) {
    table(db => db.prepare(`UPDATE asiko_storyboard_scene SET qc='unverified',
      qc_reason='QC storyboard belum terverifikasi (Gemini tidak tersedia)', updated_at=? WHERE id=?`)
      .run(Date.now(), id));
    // Unverified is not a redraw reason: the gate re-QCs this same still
    // automatically once Gemini is back (throttled in the QC loop).
    return { qc: 'unverified' as const };
  }
  try {
    const answer = await write({
      system: 'You are a strict product-fidelity storyboard QC. Pass only stills clearly matching the reference photo and the required shot.',
      prompt: storyboardQcPrompt({ productName: context.draft.product.name,
        key: String(scene.scene_key) as SceneKey, hook: scene.hook ? String(scene.hook) : undefined }),
      images: [{ mimeType: photo.mime, data: photo.bytes }, { mimeType: image.mime, data: image.bytes }],
    });
    const verdict = classifyStoryboardVerdict(parseStoryboardVerdict(answer));
    table(db => db.prepare(`UPDATE asiko_storyboard_scene SET qc=?, qc_reason=?, unverified_attempts=0, updated_at=? WHERE id=?`)
      .run(verdict.qc, verdict.qc === 'pass' ? null : verdict.problems.join(', ').slice(0, 300), Date.now(), id));
    // Proven mismatch/glitch: redraw automatically with the reason in the
    // prompt (owner mode included — approval comes after QC passes).
    if (verdict.qc === 'fix' && storyboardModeForDraft(String(scene.draft_id)) !== 'off')
      autoRetryBlockingStoryboardScenes(String(scene.draft_id));
    return { qc: verdict.qc, problems: verdict.problems };
  } catch {
    table(db => db.prepare(`UPDATE asiko_storyboard_scene SET qc='unverified',
      qc_reason='QC storyboard belum terverifikasi (Gemini gagal)', updated_at=? WHERE id=?`).run(Date.now(), id));
    return { qc: 'unverified' as const };
  }
}

// --- Owner actions ---

export function approveStoryboardScene(id: string, now = Date.now()) {
  // Audit 20 Des / owner rule: a scene QC proved differs from the photo
  // (fix), an unverified scene, and a server-fallback composite can NEVER
  // be owner-approved into the render gate — regenerate, fix the product
  // photo, or re-QC. Only a QC-pass scene may be approved.
  return table(db => Number(db.prepare(`UPDATE asiko_storyboard_scene SET owner='approved', updated_at=?
    WHERE id=? AND state='ready' AND qc='pass' AND COALESCE(source,'')<>'server-fallback'`).run(now, id).changes) > 0);
}

/** Owner asks for a new take of one scene: variant bumps (new background /
 * pose / composition), the still is redrawn in Flow and QC'd again. */
export function regenerateStoryboardScene(id: string, now = Date.now(), resetAttempts = true, fixReason?: string) {
  const scene = table(db => db.prepare(`SELECT ${COLUMNS} FROM asiko_storyboard_scene WHERE id=?`).get(id) as Row | undefined);
  if (!scene) return false;
  const context = readDraftContext(String(scene.draft_id));
  if (!context?.draft.product) return false;
  const variant = Number(scene.variant ?? 0) + 1;
  const background = activeBackground(ADMIN_SPACE, context.profileId);
  const plan = storyboardScenePlans({
    seed: `${context.profileId}|${context.draft.scheduledAt ?? ''}|${scene.draft_id}`,
    productName: context.draft.product.name, title: context.draft.brief.title,
    caption: context.draft.caption, goal: context.draft.brief.goal,
    backgroundLook: background?.look || background?.name, knowledge: context.draft.product.knowledge,
    rows: [{ part: String(scene.part), visual: String(scene.visual ?? ''), line: String(scene.line ?? '') }],
    variant,
  }).find(item => item.key === scene.scene_key);
  if (!plan) return false;
  const prompt = fixReason
    ? `QC FIX REQUIRED — previous still rejected: ${fixReason}. Correct exactly that.` +
      qcFixHint(fixReason, String(scene.scene_key) as SceneKey) + ' ' + plan.prompt + ' ' +
      'product identical to the reference photo (shape, dimensions, colour, pattern, logo), correct distinct shot for this scene, ' +
      'no glitch (nothing floating/spinning/duplicated/clipping, intact hands/face), thumbnail text only in the safe zone.'
    : plan.prompt;
  return table(db => Number(db.prepare(`UPDATE asiko_storyboard_scene SET variant=?, prompt=?, hook=?,
      visual=?, state='queued', qc='pending', qc_reason=NULL, owner='pending', source=NULL,
      error=NULL, image=NULL, mime=NULL, lease_token=NULL, claim_expires=NULL,
      attempts=CASE WHEN ? THEN 0 ELSE attempts END,
      qc_attempts=CASE WHEN ? THEN 0 ELSE qc_attempts END, updated_at=?
    WHERE id=?`).run(variant, prompt, plan.hook ?? null, plan.visual, resetAttempts ? 1 : 0, resetAttempts ? 1 : 0, now, id).changes) > 0);
}

/** Owner approves the whole storyboard at once (the direct action on the
 * waiting reason): every ready scene is approved, so the gate opens and the
 * queue can render immediately. Scenes not drawn yet cannot be approved. */
export function approveStoryboardDraft(draftId: string, now = Date.now()) {
  const scenes = storyboardScenes(draftId);
  // Approve-all never waves a QC rejection through: every scene must have
  // passed QC (or already be owner-approved scene by scene).
  if (!scenes.length || scenes.some(scene => scene.state !== 'ready'
    || scene.source === 'server-fallback'
    || (scene.qc !== 'pass' && scene.owner !== 'approved'))) return false;
  return table(db => Number(db.prepare(`UPDATE asiko_storyboard_scene SET owner='approved', updated_at=?
    WHERE draft_id=? AND state='ready'`).run(now, draftId).changes) > 0);
}

/** Regenerates only the scenes blocking the gate (QC fix / unverified /
 * owner asked regenerate), leaving passed scenes untouched. */
export function regenerateBlockingStoryboardScenes(draftId: string, now = Date.now()) {
  const blocking = storyboardScenes(draftId).filter(scene =>
    scene.owner === 'regenerate' || (scene.state === 'ready' && scene.qc !== 'pass' && scene.owner !== 'approved'));
  let count = 0;
  for (const scene of blocking) if (regenerateStoryboardScene(scene.id, now)) count++;
  return count;
}

/** Scenes being remade after `since` (QC regenerate / owner regenerate):
 * the finished video is superseded, so the queue must not call it ready.
 * Freshly ensured, never-drawn scenes (attempts 0, qc pending) do not count:
 * opening the detail of an already-rendered draft creates those rows. */
export function storyboardRemakePending(draftId: string, since = 0): boolean {
  return storyboardScenes(draftId).some(scene =>
    scene.updatedAt > since && scene.state !== 'ready' &&
    (scene.attempts > 0 || scene.owner === 'regenerate' || scene.qc === 'fix' || scene.qc === 'unverified'));
}
