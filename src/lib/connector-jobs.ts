import { RENDER_AHEAD_MS } from './render-ahead';
import { normalizeConnectorResources } from './connector-resources';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Flow render jobs for the local connector. Same persistence pattern as tiktok-direct-queue.ts (node:sqlite,
// one connection per operation, CREATE TABLE IF NOT EXISTS), so jobs survive a server restart.
// A claim goes stale after CLAIM_MS without a heartbeat, so a connector that dies mid-render never blocks the queue.
export const connectorJobStates = ['queued', 'claimed', 'running', 'waiting', 'done', 'failed'] as const;
export type ConnectorJobState = (typeof connectorJobStates)[number];
export type ConnectorJob = {
  id: string; draftId: string; duration: number; resolution: string; profileIds: string[];
  dueAt?: number|null;
  state: ConnectorJobState; error: string | null;
  createdAt: number; startedAt: number | null; finishedAt: number | null;
  // The real credit charge as Flow reported it, plus the estimate it was checked against.
  creditsCharged?: number | null; creditsEstimated?: number | null; billing?: unknown;
  // Account-slot control (slice 4). Null on legacy jobs and while the flag is
  // off: those keep the connector pool's existing account choice.
  slotId?: string | null; slotAccountRef?: string | null; slotBusinessProfileId?: string | null;
  // Machine/profile the active slot was bound to, when known: the claim
  // affinity check uses them and the job row keeps them for audit.
  slotMachine?: string | null; slotProfileRef?: string | null;
  slotAllowFallback?: boolean; slotFallbacks?: { slotId: string; accountRef: string }[];
  // How many times this job has parked, and since when it first parked:
  // drives the insufficient-balance backoff and the draft-gone bound.
  slotWaitAttempts?: number; slotWaitSince?: number | null;
  usedSlotId?: string | null; usedAccountRef?: string | null; usedFallback?: boolean;
};
export const CLAIM_MS = 90_000;

function dbWork<T>(work: (db: DatabaseSync) => T) {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) throw new Error('Absolute database path required');
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS connector_job(id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, duration INTEGER NOT NULL,
        resolution TEXT NOT NULL, profile_ids TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL,
        started_at INTEGER, finished_at INTEGER, claim_expires INTEGER, due_at INTEGER,
        credits_charged INTEGER, credits_estimated INTEGER, billing TEXT, slot_id TEXT, slot_account_ref TEXT,
        slot_business_profile_id TEXT, slot_allow_fallback INTEGER, slot_fallbacks TEXT,
        slot_machine TEXT, slot_profile_ref TEXT, slot_wait_attempts INTEGER, slot_wait_since INTEGER,
        used_slot_id TEXT, used_account_ref TEXT, used_fallback INTEGER);
      CREATE TABLE IF NOT EXISTS connector_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connector_status(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL, reported_at INTEGER NOT NULL);`);
    // A database created before billing existed lacks the billing columns. ALTER fails when a column is already
    // there, so each one is added only when it is missing (safe on every call, new and old databases alike).
    const present = new Set((db.prepare('PRAGMA table_info(connector_job)').all() as { name: string }[]).map(column => column.name));
    for (const column of ['credits_charged INTEGER', 'credits_estimated INTEGER', 'billing TEXT', 'due_at INTEGER',
      'slot_id TEXT', 'slot_account_ref TEXT', 'slot_business_profile_id TEXT', 'slot_allow_fallback INTEGER',
      'slot_fallbacks TEXT', 'slot_machine TEXT', 'slot_profile_ref TEXT',
      'slot_wait_attempts INTEGER', 'slot_wait_since INTEGER',
      'used_slot_id TEXT', 'used_account_ref TEXT', 'used_fallback INTEGER']) {
      if (!present.has(column.split(' ')[0])) db.exec('ALTER TABLE connector_job ADD COLUMN ' + column);
    }
    return work(db);
  } finally { db.close(); }
}

type Row = { id: string; draft_id: string; duration: number; resolution: string; profile_ids: string; due_at?:number|null;
  state: string; created_at: number; started_at: number | null; finished_at: number | null;
  code?: string | null; credits_charged?: number | null; credits_estimated?: number | null; billing?: string | null;
  slot_id?: string | null; slot_account_ref?: string | null; slot_business_profile_id?: string | null;
  slot_machine?: string | null; slot_profile_ref?: string | null;
  slot_wait_attempts?: number | null; slot_wait_since?: number | null;
  slot_allow_fallback?: number | null; slot_fallbacks?: string | null;
  used_slot_id?: string | null; used_account_ref?: string | null; used_fallback?: number | null };

function toJob(row: Row): ConnectorJob {
  const billing = typeof row.billing === 'string' && row.billing ? JSON.parse(row.billing) as unknown : null;
  return {
    id: row.id, draftId: row.draft_id, duration: row.duration, resolution: row.resolution,
    profileIds: JSON.parse(row.profile_ids) as string[], state: row.state as ConnectorJobState, error: row.code ?? null,
    createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at,dueAt:row.due_at??null,
    creditsCharged: row.credits_charged ?? null, creditsEstimated: row.credits_estimated ?? null, billing,
    slotId: row.slot_id ?? null, slotAccountRef: row.slot_account_ref ?? null,
    slotBusinessProfileId: row.slot_business_profile_id ?? null,
    slotMachine: row.slot_machine ?? null, slotProfileRef: row.slot_profile_ref ?? null,
    slotWaitAttempts: row.slot_wait_attempts ?? 0, slotWaitSince: row.slot_wait_since ?? null,
    slotAllowFallback: row.slot_allow_fallback === 1,
    slotFallbacks: row.slot_fallbacks ? JSON.parse(row.slot_fallbacks) : [],
    usedSlotId: row.used_slot_id ?? null, usedAccountRef: row.used_account_ref ?? null,
    usedFallback: row.used_fallback === 1,
  };
}

const select = `SELECT j.id,j.draft_id,j.duration,j.resolution,j.profile_ids,j.state,j.created_at,j.started_at,j.finished_at,
  j.credits_charged,j.credits_estimated,j.billing,j.due_at,j.slot_id,j.slot_account_ref,j.slot_business_profile_id,
  j.slot_allow_fallback,j.slot_fallbacks,j.slot_machine,j.slot_profile_ref,
  j.slot_wait_attempts,j.slot_wait_since,j.used_slot_id,j.used_account_ref,j.used_fallback,
  e.code AS code FROM connector_job j LEFT JOIN connector_job_error e ON e.id=j.id`;

// A job Flow already charged for must never park, resume, or return to the
// queue: rendering it again would spend the same credits twice. The charge
// may sit in the column, in the billing JSON, or both, so every guard below
// checks both. This invariant lives here, in the server library, so no
// route or caller can park a charged job by forgetting to check.
const CHARGED_SQL = `(COALESCE(credits_charged,0)>0 OR (billing IS NOT NULL AND json_valid(billing)
  AND COALESCE(CAST(json_extract(billing,'$.charged') AS REAL),0)>0))`;
export function jobCreditsCharged(job: Pick<ConnectorJob, 'creditsCharged' | 'billing'>): number {
  const fromBilling = Number((job.billing as { charged?: unknown } | null)?.charged);
  return Math.max(Number(job.creditsCharged ?? 0) || 0, Number.isFinite(fromBilling) ? fromBilling : 0);
}
function rowCharged(row: { credits_charged?: number | null; billing?: string | null }): boolean {
  let billing: unknown = null;
  try { billing = row.billing ? JSON.parse(row.billing) : null; } catch { /* a damaged billing blob charges nothing */ }
  return jobCreditsCharged({ creditsCharged: row.credits_charged ?? null, billing }) > 0;
}
// Terminal/review for a job that may already have cost credits: it fails as
// render_interrupted (the existing "waits for Coba lagi" state, and late
// paid clips can still revive it), never as a slot wait the scheduler or
// reconciliation would render again by itself.
function failJobRow(db: DatabaseSync, id: string, code: string, now: number) {
  db.prepare(`UPDATE connector_job SET state='failed', finished_at=?, claim_expires=NULL,
    slot_wait_since=NULL WHERE id=?`).run(now, id);
  db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, code);
}

/**
 * Sweeps jobs that must not be rendered (again) by themselves, on every
 * queue path, flag on or off:
 * - `running` past its heartbeat: the connector died mid-render and Flow
 *   may already have charged, so it fails as render_interrupted.
 * - `queued`/`waiting` already charged: no legitimate path charges a job
 *   before it is claimed or while it parks, so such a row (written before
 *   the charged guard existed) also fails as render_interrupted instead
 *   of being handed out or resumed.
 * - `claimed` past its heartbeat and already charged: billing was recorded
 *   but the connector died before wait/fail, so it is not reclaimable.
 * A claimed/running job inside its heartbeat is left alone: billing may
 * legitimately be recorded while its delivery is still finishing.
 */
export function sweepExpiredConnectorJobs(now = Date.now()): number {
  return dbWork(db => {
    const lost = db.prepare(`SELECT id FROM connector_job WHERE
      (state='running' AND claim_expires<=?)
      OR (state IN ('queued','waiting') AND ${CHARGED_SQL})
      OR (state='claimed' AND claim_expires<=? AND ${CHARGED_SQL})`).all(now, now) as { id: string }[];
    for (const { id } of lost) failJobRow(db, id, 'render_interrupted', now);
    return lost.length;
  });
}

// Stores what Flow really charged, next to the estimate it was checked against. The charged figure is Flow's own
// number and is never recomputed here; it is kept even if the delivery is refused afterwards, because the credits
// were spent the moment the video rendered. The recorded charge never goes
// down: a later billing report without a charge must not erase the proof
// that credits were spent (the charged guards above rely on it).
export function recordBilling(id: string, billing: { charged?: unknown; estimated?: unknown }) {
  const charged = Number.isFinite(billing?.charged) ? Number(billing.charged) : null;
  const estimated = Number.isFinite(billing?.estimated) ? Number(billing.estimated) : null;
  return dbWork(db => db.prepare(`UPDATE connector_job SET
    credits_charged=CASE WHEN COALESCE(credits_charged,0)>=COALESCE(?,0) THEN credits_charged ELSE ? END,
    credits_estimated=?, billing=? WHERE id=?`)
    .run(charged, charged, estimated, JSON.stringify(billing), id).changes === 1);
}

export function createConnectorJob(draftId: string, duration: number, resolution: string, profileIds: string[]) {
  const job = { id: randomUUID(), draftId, duration, resolution, profileIds };
  dbWork(db => db.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at)
    VALUES(?,?,?,?,?,'queued',?)`).run(job.id, job.draftId, job.duration, job.resolution, JSON.stringify(job.profileIds), Date.now()));
  return job;
}

export function ensureConnectorJob(draftId: string, duration: number, resolution: string, profileIds: string[]) {
  return dbWork(db => {
    const existing = db.prepare("SELECT id FROM connector_job WHERE draft_id=? AND state IN ('queued','claimed','running','waiting','done') LIMIT 1").get(draftId) as {id:string}|undefined;
    if (existing) return getConnectorJob(existing.id);
    const job = {id:randomUUID(),draftId,duration,resolution,profileIds};
    db.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at) VALUES(?,?,?,?,?,'queued',?)`).run(job.id,draftId,duration,resolution,JSON.stringify(profileIds),Date.now());
    return job;
  });
}

export function ensureScheduledConnectorJob(draftId:string,duration:number,resolution:string,profileIds:string[],dueAt:number){
  return dbWork(db=>{
    const existing=db.prepare("SELECT id FROM connector_job WHERE draft_id=? AND state IN ('queued','claimed','running','waiting','done') LIMIT 1").get(draftId) as {id:string}|undefined;
    if(existing){db.prepare('UPDATE connector_job SET due_at=? WHERE id=? AND state=\'queued\'').run(dueAt,existing.id);return getConnectorJob(existing.id)}
    const job={id:randomUUID(),draftId,duration,resolution,profileIds};
    db.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at,due_at) VALUES(?,?,?,?,?,'queued',?,?)`).run(job.id,draftId,duration,resolution,JSON.stringify(profileIds),Date.now(),dueAt);
    return {...job,dueAt};
  });
}

// Atomically hands the oldest queued job (or one whose claim expired before it started rendering) to exactly one caller.
// A job goes `running` with its first heartbeat, which the connector sends right before Flow may spend credits. One
// that stops heartbeating while running (PC switched off, connector restarted mid-render) may already have cost
// credits, so it is NOT rendered again by itself: it fails as render_interrupted and waits for "Coba lagi".
// A video is rendered as soon as a Flow account can pay for it, up to RENDER_AHEAD_MS before it is posted; the
// soonest post goes first.
export { RENDER_AHEAD_MS };
export function claimConnectorJob(now = Date.now()) {
  sweepExpiredConnectorJobs(now);
  const row = dbWork(db => db.prepare(`UPDATE connector_job SET state='claimed', started_at=COALESCE(started_at,?), claim_expires=?
    WHERE id=(SELECT id FROM connector_job WHERE (state='queued' OR (state='claimed' AND claim_expires<=?))
      AND (due_at IS NULL OR due_at<=?) AND NOT ${CHARGED_SQL}
    ORDER BY COALESCE(due_at, created_at), created_at LIMIT 1) RETURNING *`).get(now, now + CLAIM_MS, now, now + RENDER_AHEAD_MS) as Row | undefined);
  return row ? toJob(row) : undefined;
}

// Keeps a running job alive: without this the claim expires and another connector may take the job over.
export function heartbeatConnectorJob(id: string, now = Date.now()) {
  return dbWork(db => db.prepare(`UPDATE connector_job SET state='running', claim_expires=? WHERE id=? AND state IN ('claimed','running')`)
    .run(now + CLAIM_MS, id).changes === 1);
}

export function completeConnectorJob(id: string, now = Date.now()) {
  return dbWork(db => db.prepare(`UPDATE connector_job SET state='done', finished_at=?, claim_expires=NULL WHERE id=? AND state IN ('claimed','running')`)
    .run(now, id).changes === 1);
}

// A job failed as render_interrupted (its connector restarted, or could not reach the server for a while) may still
// have its paid clips on the connector, which sends them again by itself. When they arrive the job is taken back,
// unless the owner already asked for a new render of the same draft ("Coba lagi"): then the late clips are refused.
export function reviveInterruptedJob(id: string, now = Date.now()) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const job = db.prepare(`SELECT j.draft_id FROM connector_job j JOIN connector_job_error e ON e.id=j.id
        WHERE j.id=? AND j.state='failed' AND e.code='render_interrupted'`).get(id) as { draft_id: string } | undefined;
      const other = job && db.prepare(`SELECT 1 FROM connector_job WHERE draft_id=? AND id<>? AND state IN ('queued','claimed','running','waiting','done') LIMIT 1`)
        .get(job.draft_id, id);
      if (!job || other) { db.exec('ROLLBACK'); return false; }
      db.prepare(`UPDATE connector_job SET state='running', finished_at=NULL, claim_expires=? WHERE id=?`).run(now + CLAIM_MS, id);
      db.prepare('DELETE FROM connector_job_error WHERE id=?').run(id);
      db.exec('COMMIT');
      return true;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

export function failConnectorJob(id: string, code: string, now = Date.now()) {
  return dbWork(db => {
    if (db.prepare(`UPDATE connector_job SET state='failed', finished_at=?, claim_expires=NULL WHERE id=? AND state IN ('claimed','running')`)
      .run(now, id).changes !== 1) return false;
    db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, code);
    return true;
  });
}

export function getConnectorJob(id: string) {
  const row = dbWork(db => db.prepare(select + ' WHERE j.id=?').get(id)) as Row | undefined;
  return row ? toJob(row) : undefined;
}

export function listConnectorJobs(limit = 50) {
  return (dbWork(db => db.prepare(select + ' ORDER BY j.created_at DESC LIMIT ?').all(limit)) as Row[]).map(toJob);
}

export type JobSlotConstraint = {
  slotId: string; accountRef: string; businessProfileId: string;
  machine?: string; profileRef?: string;
  allowFallback: boolean;
  fallbackSlots: { slotId: string; accountRef: string; machine?: string; profileRef?: string }[];
};

/** Attaches the active-slot constraint chosen at claim time to a claimed job. */
export function attachSlotConstraint(id: string, constraint: JobSlotConstraint) {
  return dbWork(db => db.prepare(`UPDATE connector_job SET slot_id=?, slot_account_ref=?,
    slot_business_profile_id=?, slot_machine=?, slot_profile_ref=?,
    slot_allow_fallback=?, slot_fallbacks=?,
    used_slot_id=NULL, used_account_ref=NULL, used_fallback=NULL
    WHERE id=? AND state='claimed'`).run(constraint.slotId, constraint.accountRef,
    constraint.businessProfileId, constraint.machine ?? null, constraint.profileRef ?? null,
    constraint.allowFallback ? 1 : 0,
    JSON.stringify(constraint.fallbackSlots), id).changes === 1);
}

/**
 * Parks a job before any credit is spent because the active Flow slot cannot
 * pay or is not ready. The same job row waits; it is not failed and no second
 * job is created for the draft.
 *
 * A job Flow already charged for can never park: it fails terminally as
 * render_interrupted (review / "Coba lagi") instead of waiting to render
 * again and spend twice. Returns 'waiting' when parked, 'failed' when the
 * charged guard terminally failed it, and false when the job was not in a
 * parkable state at all.
 */
export const SLOT_WAIT_RETRY_MS = 60_000;
// Insufficient-balance / not-ready waits back off in tiers instead of
// resuming, claiming, switching windows, and re-reading the balance every
// minute: 1, 2, 5, 10, then 15 minutes. A refill is still picked up within
// the tier, and activating another slot resumes immediately (that path
// resets the attempt count). Waits a user action fixes (no active slot,
// unconnected) keep the flat minute: reconciliation for those is a cheap
// server-side check that never touches a connector window.
const SLOT_WAIT_BACKOFF_MS = [60_000, 120_000, 300_000, 600_000, 900_000];
export function slotWaitRetryMs(code: string, attempts: number): number {
  if (code !== 'active_flow_slot_insufficient' && code !== 'active_flow_slot_not_ready') {
    return SLOT_WAIT_RETRY_MS;
  }
  return SLOT_WAIT_BACKOFF_MS[Math.min(Math.max(attempts, 1), SLOT_WAIT_BACKOFF_MS.length) - 1];
}
export function waitOrFailChargedConnectorJob(
  id: string, code: string, constraint?: JobSlotConstraint, businessProfileId?: string, now = Date.now(),
): 'waiting' | 'failed' | false {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state, credits_charged, billing, slot_wait_attempts
        FROM connector_job WHERE id=?`).get(id) as
        { state: string; credits_charged: number | null; billing: string | null; slot_wait_attempts: number | null } | undefined;
      if (!row || (row.state !== 'claimed' && row.state !== 'running')) { db.exec('ROLLBACK'); return false; }
      if (rowCharged(row)) { failJobRow(db, id, 'render_interrupted', now); db.exec('COMMIT'); return 'failed'; }
      const attempts = (row.slot_wait_attempts ?? 0) + 1;
      const retryAt = now + slotWaitRetryMs(code, attempts);
      if (constraint) {
        db.prepare(`UPDATE connector_job SET state='waiting', claim_expires=?, slot_id=?,
          slot_account_ref=?, slot_business_profile_id=?, slot_machine=?, slot_profile_ref=?,
          slot_allow_fallback=?, slot_fallbacks=?, slot_wait_attempts=?,
          slot_wait_since=COALESCE(slot_wait_since,?)
          WHERE id=?`).run(retryAt, constraint.slotId, constraint.accountRef,
          constraint.businessProfileId, constraint.machine ?? null, constraint.profileRef ?? null,
          constraint.allowFallback ? 1 : 0, JSON.stringify(constraint.fallbackSlots), attempts, now, id);
      } else {
        db.prepare(`UPDATE connector_job SET state='waiting', claim_expires=?,
          slot_business_profile_id=COALESCE(?, slot_business_profile_id),
          slot_wait_attempts=?, slot_wait_since=COALESCE(slot_wait_since,?)
          WHERE id=?`).run(retryAt, businessProfileId ?? null, attempts, now, id);
      }
      db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, code);
      db.exec('COMMIT');
      return 'waiting';
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}
export function waitConnectorJob(id: string, code: string, constraint?: JobSlotConstraint, businessProfileId?: string, now = Date.now()) {
  return waitOrFailChargedConnectorJob(id, code, constraint, businessProfileId, now) === 'waiting';
}

/**
 * After the user activates another Flow slot, waiting jobs for that business
 * profile resume as the same rows with the new constraint. A charged
 * waiting row (only possible from before the charged guard) is terminally
 * failed instead of resumed, so this can never render twice. The user's
 * explicit activation resets the backoff attempt count.
 */
export function resumeWaitingSlotJobs(constraint: JobSlotConstraint, now = Date.now()) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const rows = db.prepare(`SELECT id, credits_charged, billing FROM connector_job WHERE state='waiting'
        AND slot_business_profile_id=?`).all(constraint.businessProfileId) as
        { id: string; credits_charged: number | null; billing: string | null }[];
      const update = db.prepare(`UPDATE connector_job SET state='queued', claim_expires=NULL,
        slot_id=?, slot_account_ref=?, slot_machine=?, slot_profile_ref=?,
        slot_allow_fallback=?, slot_fallbacks=?, slot_wait_attempts=0, slot_wait_since=NULL,
        used_slot_id=NULL, used_account_ref=NULL, used_fallback=NULL WHERE id=? AND state='waiting'`);
      const clear = db.prepare('DELETE FROM connector_job_error WHERE id=?');
      let resumed = 0;
      for (const row of rows) {
        if (rowCharged(row)) { failJobRow(db, row.id, 'render_interrupted', now); continue; }
        update.run(constraint.slotId, constraint.accountRef, constraint.machine ?? null,
          constraint.profileRef ?? null, constraint.allowFallback ? 1 : 0,
          JSON.stringify(constraint.fallbackSlots), row.id);
        clear.run(row.id);
        resumed++;
      }
      db.exec('COMMIT');
      return resumed;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}


/**
 * Jobs a claim may take right now, oldest first, without claiming any.
 * Sweeps first (expired running, charged queued/waiting) so the slot claim
 * path fails a dead render exactly like the legacy path instead of leaving
 * it `running` forever while the flag is on.
 */
export function listClaimableConnectorJobs(now = Date.now(), limit = 20): ConnectorJob[] {
  sweepExpiredConnectorJobs(now);
  return (dbWork(db => db.prepare(select + ` WHERE (j.state='queued' OR (j.state='claimed' AND j.claim_expires<=?))
    AND (j.due_at IS NULL OR j.due_at<=?)
    AND NOT (COALESCE(j.credits_charged,0)>0 OR (j.billing IS NOT NULL AND json_valid(j.billing)
      AND COALESCE(CAST(json_extract(j.billing,'$.charged') AS REAL),0)>0))
    ORDER BY COALESCE(j.due_at, j.created_at), j.created_at LIMIT ?`).all(now, now + RENDER_AHEAD_MS, limit)) as Row[]).map(toJob);
}

/** Atomically claims one specific job; false when another connector won it. */
export function claimConnectorJobById(id: string, now = Date.now()): ConnectorJob | undefined {
  const row = dbWork(db => db.prepare(`UPDATE connector_job SET state='claimed',
    started_at=COALESCE(started_at,?), claim_expires=?
    WHERE id=? AND (state='queued' OR (state='claimed' AND claim_expires<=?))
    AND NOT ${CHARGED_SQL}
    RETURNING *`).get(now, now + CLAIM_MS, id, now) as Row | undefined);
  return row ? toJob(row) : undefined;
}

/**
 * Releases a claimed job back to the queue with its slot constraint cleared:
 * the claiming machine cannot serve the active account, so another machine
 * must be offered the same job instead of it parking here. A charged job is
 * never released to the queue; it fails terminally for review instead.
 */
export function releaseConnectorJob(id: string, now = Date.now()) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state, credits_charged, billing FROM connector_job WHERE id=?`).get(id) as
        { state: string; credits_charged: number | null; billing: string | null } | undefined;
      if (!row || row.state !== 'claimed') { db.exec('ROLLBACK'); return false; }
      if (rowCharged(row)) { failJobRow(db, id, 'render_interrupted', now); db.exec('COMMIT'); return false; }
      db.prepare(`UPDATE connector_job SET state='queued', claim_expires=NULL,
        slot_id=NULL, slot_account_ref=NULL, slot_business_profile_id=NULL,
        slot_machine=NULL, slot_profile_ref=NULL,
        slot_allow_fallback=NULL, slot_fallbacks=NULL,
        used_slot_id=NULL, used_account_ref=NULL, used_fallback=NULL
        WHERE id=?`).run(id);
      db.exec('COMMIT');
      return true;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

/** Clears a stale slot constraint (flag rollback) without touching state. */
export function clearSlotConstraint(id: string) {
  return dbWork(db => db.prepare(`UPDATE connector_job SET slot_id=NULL, slot_account_ref=NULL,
    slot_business_profile_id=NULL, slot_machine=NULL, slot_profile_ref=NULL,
    slot_allow_fallback=NULL, slot_fallbacks=NULL
    WHERE id=? AND state IN ('queued','claimed')`).run(id).changes === 1);
}

/** Waiting slot jobs, optionally only those whose retry time has come. */
export function listWaitingSlotJobs(now = Date.now(), dueOnly = true): ConnectorJob[] {
  return (dbWork(db => db.prepare(select + ` WHERE j.state='waiting'
    ${dueOnly ? 'AND (j.claim_expires IS NULL OR j.claim_expires<=?)' : ''}
    ORDER BY j.created_at`).all(...(dueOnly ? [now] : []))) as Row[]).map(toJob);
}

/**
 * Flag rollback: every waiting slot job returns to the legacy queue with its
 * constraint cleared, so turning the flag off never orphans a job. A charged
 * waiting row is the one exception: it fails terminally for review instead
 * of re-entering the legacy queue to render (and spend) again.
 */
export function releaseWaitingSlotJobs(now = Date.now()) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const rows = db.prepare(`SELECT id, credits_charged, billing FROM connector_job WHERE state='waiting'`).all() as
        { id: string; credits_charged: number | null; billing: string | null }[];
      const update = db.prepare(`UPDATE connector_job SET state='queued', claim_expires=NULL,
        slot_id=NULL, slot_account_ref=NULL, slot_business_profile_id=NULL,
        slot_machine=NULL, slot_profile_ref=NULL,
        slot_allow_fallback=NULL, slot_fallbacks=NULL, slot_wait_attempts=0, slot_wait_since=NULL,
        used_slot_id=NULL, used_account_ref=NULL, used_fallback=NULL
        WHERE id=? AND state='waiting'`);
      const clear = db.prepare('DELETE FROM connector_job_error WHERE id=?');
      let released = 0;
      for (const row of rows) {
        if (rowCharged(row)) { failJobRow(db, row.id, 'render_interrupted', now); continue; }
        update.run(row.id); clear.run(row.id); released++;
      }
      db.exec('COMMIT');
      return released;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

/**
 * Re-parks a waiting job with a fresh reason/profile and a backed-off retry
 * time. A charged waiting row fails terminally instead of parking again.
 */
export function reparkWaitingSlotJob(id: string, code: string, businessProfileId?: string, now = Date.now()) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state, credits_charged, billing, slot_wait_attempts
        FROM connector_job WHERE id=?`).get(id) as
        { state: string; credits_charged: number | null; billing: string | null; slot_wait_attempts: number | null } | undefined;
      if (!row || row.state !== 'waiting') { db.exec('ROLLBACK'); return false; }
      if (rowCharged(row)) { failJobRow(db, id, 'render_interrupted', now); db.exec('COMMIT'); return false; }
      const attempts = (row.slot_wait_attempts ?? 0) + 1;
      db.prepare(`UPDATE connector_job SET claim_expires=?,
        slot_business_profile_id=COALESCE(?, slot_business_profile_id),
        slot_wait_attempts=?, slot_wait_since=COALESCE(slot_wait_since,?)
        WHERE id=?`).run(now + slotWaitRetryMs(code, attempts), businessProfileId ?? null, attempts, now, id);
      db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, code);
      db.exec('COMMIT');
      return true;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

/**
 * Resumes one waiting job with a (possibly new) constraint, same row. The
 * backoff attempt count is kept: if the resumed job parks again for the
 * same insufficient balance, the next retry continues the tier sequence
 * instead of restarting the one-minute churn. A charged waiting row fails
 * terminally instead of resuming.
 */
export function resumeWaitingSlotJob(id: string, constraint: JobSlotConstraint, now = Date.now()) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state, credits_charged, billing FROM connector_job WHERE id=?`).get(id) as
        { state: string; credits_charged: number | null; billing: string | null } | undefined;
      if (!row || row.state !== 'waiting') { db.exec('ROLLBACK'); return false; }
      if (rowCharged(row)) { failJobRow(db, id, 'render_interrupted', now); db.exec('COMMIT'); return false; }
      db.prepare(`UPDATE connector_job SET state='queued', claim_expires=NULL,
        slot_id=?, slot_account_ref=?, slot_business_profile_id=?, slot_machine=?, slot_profile_ref=?,
        slot_allow_fallback=?, slot_fallbacks=?, slot_wait_since=NULL,
        used_slot_id=NULL, used_account_ref=NULL, used_fallback=NULL
        WHERE id=?`).run(constraint.slotId, constraint.accountRef,
        constraint.businessProfileId, constraint.machine ?? null, constraint.profileRef ?? null,
        constraint.allowFallback ? 1 : 0, JSON.stringify(constraint.fallbackSlots), id);
      db.prepare('DELETE FROM connector_job_error WHERE id=?').run(id);
      db.exec('COMMIT');
      return true;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

/**
 * Terminally fails a waiting job (its draft is gone past the waiting bound,
 * so no resume can ever render it). Same row, clear reason, no duplicate.
 */
export function failWaitingSlotJob(id: string, code: string, now = Date.now()) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state FROM connector_job WHERE id=?`).get(id) as { state: string } | undefined;
      if (!row || row.state !== 'waiting') { db.exec('ROLLBACK'); return false; }
      failJobRow(db, id, code, now);
      db.exec('COMMIT');
      return true;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

/** Records the Flow account that really rendered, fallback included. */
export function recordSlotUse(id: string, used: { slotId?: string | null; accountRef?: string | null; usedFallback?: boolean }) {
  if (!used.slotId && !used.accountRef) return false;
  return dbWork(db => db.prepare(`UPDATE connector_job SET used_slot_id=?, used_account_ref=?, used_fallback=?
    WHERE id=? AND state IN ('claimed','running','done','failed')`).run(
    used.slotId ?? null, used.accountRef?.toLowerCase() ?? null, used.usedFallback ? 1 : 0, id).changes === 1);
}

// The local connector reports its state (Flow windows, balances, worker) with every poll. A dashboard served from
// another machine than the connector (a VPS) cannot ask the connector directly, so it shows this last report.
export const CONNECTOR_REPORT_FRESH_MS = 90_000;
export function recordConnectorStatus(status: unknown, now = Date.now()) {
  // Each machine (the owner's PC, a VPS) keeps its own report; the dashboard shows them together.
  const machine = typeof (status as { machine?: unknown })?.machine === 'string' ? String((status as { machine: string }).machine).slice(0, 80) : 'default';
  dbWork(db => {
    db.exec('CREATE TABLE IF NOT EXISTS connector_machine_status(machine TEXT PRIMARY KEY, payload TEXT NOT NULL, reported_at INTEGER NOT NULL)');
    db.prepare('INSERT INTO connector_machine_status(machine,payload,reported_at) VALUES(?,?,?) ON CONFLICT(machine) DO UPDATE SET payload=excluded.payload, reported_at=excluded.reported_at')
      .run(machine, JSON.stringify(status), now);
  });
}
type Report = { profiles?: Record<string, unknown>[]; worker?: { running?: boolean; configured?: boolean; renderer?: boolean; busy?: boolean; lastError?: string | null; handled?: number; failed?: number } } & Record<string, unknown>;
// Every machine's last report, fresh or stale, for per-machine status views: a dead connector must stay visible
// as dead instead of being hidden by another machine that is still reporting.
export function readConnectorMachineStatuses(now = Date.now()) {
  const rows = dbWork(db => {
    db.exec('CREATE TABLE IF NOT EXISTS connector_machine_status(machine TEXT PRIMARY KEY, payload TEXT NOT NULL, reported_at INTEGER NOT NULL)');
    return db.prepare('SELECT machine, payload, reported_at FROM connector_machine_status ORDER BY reported_at DESC').all() as { machine: string; payload: string; reported_at: number }[];
  });
  return rows.map(row => {
    let report: Report = {};
    try { report = JSON.parse(row.payload) as Report; } catch { /* a damaged report shows as an empty, stale machine */ }
    return { machine: row.machine, reportedAt: row.reported_at, fresh: now - row.reported_at <= CONNECTOR_REPORT_FRESH_MS,
      profiles: report.profiles ?? [], worker: report.worker, resources: normalizeConnectorResources(report.resources) };
  });
}
// Every machine that reported within the freshness window, merged into one view: online when any machine is, busy
// when any machine renders, and every machine's Flow windows listed (each labelled with its machine).
export function readConnectorStatus(now = Date.now()) {
  const rows = dbWork(db => {
    db.exec('CREATE TABLE IF NOT EXISTS connector_machine_status(machine TEXT PRIMARY KEY, payload TEXT NOT NULL, reported_at INTEGER NOT NULL)');
    return db.prepare('SELECT machine, payload, reported_at FROM connector_machine_status ORDER BY reported_at DESC').all() as { machine: string; payload: string; reported_at: number }[];
  });
  if (!rows.length) return undefined;
  const fresh = rows.filter(row => now - row.reported_at <= CONNECTOR_REPORT_FRESH_MS);
  const latest = rows[0].reported_at;
  if (!fresh.length) return { status: JSON.parse(rows[0].payload) as Record<string, unknown>, reportedAt: latest, fresh: false };
  const reports = fresh.map(row => ({ machine: row.machine, report: JSON.parse(row.payload) as Report }));
  const workers = reports.map(item => item.report.worker).filter(Boolean) as NonNullable<Report['worker']>[];
  // A machine that can render (has a renderer and Flow windows) speaks for the worker state first.
  const able = reports.find(item => item.report.worker?.renderer && (item.report.profiles?.length ?? 0) > 0)?.report.worker;
  const status = {
    ok: true, online: true,
    machines: reports.map(item => ({ machine: item.machine, profiles: item.report.profiles?.length ?? 0, renderer: !!item.report.worker?.renderer, busy: !!item.report.worker?.busy, screen: item.report.screen === true, resources: normalizeConnectorResources(item.report.resources) })),
    profiles: reports.flatMap(item => (item.report.profiles ?? []).map(profile => ({ ...profile, id: reports.length > 1 ? `${item.machine}/${String(profile.id)}` : profile.id }))),
    // Accounts signed out of a window, each with the machine it was on.
    signedOut: reports.flatMap(item => (Array.isArray(item.report.signedOut) ? item.report.signedOut : []).map(entry => ({ ...(entry as object), machine: item.machine }))),
    // Each machine's maintenance agent report (connector/maintenance.mjs).
    maintenance: reports.flatMap(item => item.report.maintenance && typeof item.report.maintenance === 'object' ? [{ ...(item.report.maintenance as object), machine: item.machine }] : []),
    worker: workers.length ? {
      running: workers.some(w => w.running), configured: workers.some(w => w.configured), renderer: workers.some(w => w.renderer),
      busy: workers.some(w => w.busy), lastError: (able ?? workers[0]).lastError ?? null,
      handled: workers.reduce((sum, w) => sum + (w.handled ?? 0), 0), failed: workers.reduce((sum, w) => sum + (w.failed ?? 0), 0),
    } : undefined,
  };
  return { status: status as Record<string, unknown>, reportedAt: latest, fresh: true };
}
