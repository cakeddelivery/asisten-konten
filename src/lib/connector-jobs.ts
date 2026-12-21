import { RENDER_AHEAD_MS } from './render-ahead';
import { KNOWN_FAIL_CODES, normalizeConnectorResources, opaqueUsername, plausibleAccountEmail, safeFailCode, safeMachineName, sanitizeFlowProjectUrl, sanitizeFreeText, sanitizeSecretBearingValue } from './connector-resources';
import { failCode } from './fail-code';
import { OVERDUE_GRACE_MS } from './overdue-skip';
import { randomBytes, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Flow render jobs for the local connector. Same persistence pattern as tiktok-direct-queue.ts (node:sqlite,
// one connection per operation, CREATE TABLE IF NOT EXISTS), so jobs survive a server restart.
// A claim goes stale after CLAIM_MS without a heartbeat, so a connector that dies mid-render never blocks the queue.
export const connectorJobStates = ['queued', 'claimed', 'running', 'waiting', 'done', 'failed', 'skipped'] as const;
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
  // Render provenance recorded at claim: which machine/connector/brief
  // produced this video. Null on renders claimed by a legacy connector.
  renderMachine?: string | null; renderRelease?: number | null;
  renderHash?: string | null; renderBrief?: string | null;
  repairNote?: string | null;
  // Lease ownership token, present ONLY on the object a claim returns (and
  // therefore only in the claim response). Reads (get/list/GET) never carry
  // it: whoever holds the token is the one connector allowed to mutate the
  // job until the lease expires or another claim rotates it.
  leaseToken?: string;
};
// A connector mutation must prove it still owns the lease: the token issued
// at claim time, presented before the lease expires. Passing a guard (even
// with a null/absent token, as the connector routes do for a request that
// carried none) enforces the check atomically in the UPDATE's WHERE clause,
// so a previous owner whose claim expired and was reclaimed can no longer
// heartbeat, wait, fail, complete, deliver, or record billing/slot use.
// Omitting the guard is reserved for internal server paths (sweep,
// reconcile, release-waiting, the claim route's own park/release of a job it
// just claimed for nobody); no connector request can reach those.
export type LeaseGuard = { leaseToken?: string | null };
const leaseSql = (guard: LeaseGuard | undefined, now: number) =>
  guard === undefined ? { sql: '', params: [] as (string | number)[] }
    : { sql: ' AND lease_token IS NOT NULL AND lease_token=? AND claim_expires>?',
        params: [typeof guard.leaseToken === 'string' ? guard.leaseToken : '', now] as (string | number)[] };
const leaseMatches = (row: { lease_token?: string | null; claim_expires?: number | null },
  guard: LeaseGuard | undefined, now: number) =>
  guard === undefined || (typeof guard.leaseToken === 'string' && guard.leaseToken.length > 0 &&
    row.lease_token === guard.leaseToken && (row.claim_expires ?? 0) > now);
export const CLAIM_MS = 90_000;
// Every failure code stored on a job passes the safe shape: a connector
// sending free text (or a secret) as its fail code stores only the mapped
// known code or the generic fallback, never the raw value. Reads apply
// the same shape to rows written before this existed.
const storedFailCode = (code: string) => safeFailCode(failCode(code));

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
        used_slot_id TEXT, used_account_ref TEXT, used_fallback INTEGER,
        lease_token TEXT, lease_owner TEXT, delivery_started_at INTEGER,
        render_machine TEXT, render_release INTEGER, render_hash TEXT, render_brief TEXT, repair_note TEXT);
      CREATE TABLE IF NOT EXISTS connector_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connector_status(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL, reported_at INTEGER NOT NULL);`);
    // A database created before billing existed lacks the billing columns. ALTER fails when a column is already
    // there, so each one is added only when it is missing (safe on every call, new and old databases alike).
    const present = new Set((db.prepare('PRAGMA table_info(connector_job)').all() as { name: string }[]).map(column => column.name));
    for (const column of ['credits_charged INTEGER', 'credits_estimated INTEGER', 'billing TEXT', 'due_at INTEGER',
      'slot_id TEXT', 'slot_account_ref TEXT', 'slot_business_profile_id TEXT', 'slot_allow_fallback INTEGER',
      'slot_fallbacks TEXT', 'slot_machine TEXT', 'slot_profile_ref TEXT',
      'slot_wait_attempts INTEGER', 'slot_wait_since INTEGER',
      'used_slot_id TEXT', 'used_account_ref TEXT', 'used_fallback INTEGER',
      'lease_token TEXT', 'lease_owner TEXT', 'delivery_started_at INTEGER',
      'render_machine TEXT', 'render_release INTEGER', 'render_hash TEXT', 'render_brief TEXT', 'repair_note TEXT']) {
      if (present.has(column.split(' ')[0])) continue;
      // Two server processes migrating at once: the loser of the race sees
      // "duplicate column" and must carry on, not fail every later call.
      try { db.exec('ALTER TABLE connector_job ADD COLUMN ' + column); }
      catch (error) { if (!/duplicate column/i.test(String((error as Error)?.message ?? error))) throw error; }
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
  used_slot_id?: string | null; used_account_ref?: string | null; used_fallback?: number | null;
  render_machine?: string | null; render_release?: number | null; render_hash?: string | null; render_brief?: string | null; repair_note?: string | null };

function toJob(row: Row): ConnectorJob {
  // Billing is sanitized on the way out too: a row written before the
  // allowlist existed (or by a buggy connector) must not hand a stored
  // cookie/session/token back to any reader.
  let billing: unknown = null;
  if (typeof row.billing === 'string' && row.billing) {
    try { billing = sanitizeConnectorBilling(JSON.parse(row.billing)) ?? null; } catch { billing = null; }
  }
  let slotFallbacks: ConnectorJob['slotFallbacks'] = [];
  if (row.slot_fallbacks) {
    try {
      const parsed = JSON.parse(row.slot_fallbacks) as unknown;
      if (Array.isArray(parsed)) {
        slotFallbacks = parsed.flatMap(item => {
          const entry = item as { slotId?: unknown; accountRef?: unknown; machine?: unknown; profileRef?: unknown };
          return typeof entry?.slotId === 'string' && typeof entry?.accountRef === 'string'
            ? [{ slotId: entry.slotId, accountRef: entry.accountRef,
                ...(typeof entry.machine === 'string' ? { machine: entry.machine } : {}),
                ...(typeof entry.profileRef === 'string' ? { profileRef: entry.profileRef } : {}) }]
            : [];
        });
      }
    } catch { slotFallbacks = []; }
  }
  return {
    id: row.id, draftId: row.draft_id, duration: row.duration, resolution: row.resolution,
    profileIds: JSON.parse(row.profile_ids) as string[], state: row.state as ConnectorJobState,
    error: row.code ? storedFailCode(row.code) : null,
    createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at,dueAt:row.due_at??null,
    creditsCharged: row.credits_charged ?? null, creditsEstimated: row.credits_estimated ?? null, billing,
    slotId: row.slot_id ?? null, slotAccountRef: row.slot_account_ref ?? null,
    slotBusinessProfileId: row.slot_business_profile_id ?? null,
    slotMachine: row.slot_machine ?? null, slotProfileRef: row.slot_profile_ref ?? null,
    slotWaitAttempts: row.slot_wait_attempts ?? 0, slotWaitSince: row.slot_wait_since ?? null,
    slotAllowFallback: row.slot_allow_fallback === 1,
    slotFallbacks,
    usedSlotId: row.used_slot_id ?? null, usedAccountRef: row.used_account_ref ?? null,
    usedFallback: row.used_fallback === 1,
    renderMachine: safeMachineName(row.render_machine) ?? null,
    renderRelease: typeof row.render_release === 'number' && row.render_release > 0 ? row.render_release : null,
    renderHash: typeof row.render_hash === 'string' && /^[0-9a-f]{12,16}$/i.test(row.render_hash) ? row.render_hash : null,
    renderBrief: cleanBriefVersion(row.render_brief) ?? null,
    repairNote: cleanText(row.repair_note, 600) ?? null,
  };
}

const select = `SELECT j.id,j.draft_id,j.duration,j.resolution,j.profile_ids,j.state,j.created_at,j.started_at,j.finished_at,
  j.credits_charged,j.credits_estimated,j.billing,j.due_at,j.slot_id,j.slot_account_ref,j.slot_business_profile_id,
  j.slot_allow_fallback,j.slot_fallbacks,j.slot_machine,j.slot_profile_ref,
  j.slot_wait_attempts,j.slot_wait_since,j.used_slot_id,j.used_account_ref,j.used_fallback,
  j.render_machine,j.render_release,j.render_hash,j.render_brief,j.repair_note,
  e.code AS code FROM connector_job j LEFT JOIN connector_job_error e ON e.id=j.id`;

// A job Flow already charged for must never park, resume, or return to the
// queue: rendering it again would spend the same credits twice. The charge
// may sit in the column, in the billing JSON, or both, so every guard below
// checks both. This invariant lives here, in the server library, so no
// route or caller can park a charged job by forgetting to check.
// The CASE guards every json_extract: SQLite does not promise AND
// short-circuit order, and json_extract on a damaged billing blob throws.
const SAFE_BILLING_SQL = `(CASE WHEN billing IS NOT NULL AND json_valid(billing) THEN billing ELSE '{}' END)`;
const CHARGED_SQL = `(COALESCE(credits_charged,0)>0
  OR COALESCE(CAST(json_extract(${SAFE_BILLING_SQL},'$.charged') AS REAL),0)>0
  OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_type(${SAFE_BILLING_SQL},'$.scenes')='array'
      THEN json_extract(${SAFE_BILLING_SQL},'$.scenes') ELSE '[]' END)
    WHERE type='object' AND COALESCE(CAST(json_extract(value,'$.charged') AS REAL),0)>0))`;
/** What a billing payload says Flow charged: the total, or the per-scene sum when that is larger. */
export function billingCreditsCharged(billing: unknown): number {
  if (!billing || typeof billing !== 'object' || Array.isArray(billing)) return 0;
  const value = billing as { charged?: unknown; scenes?: unknown };
  const total = Number(value.charged);
  const scenes = Array.isArray(value.scenes)
    ? value.scenes.reduce((sum, scene) => {
        const charged = Number((scene as { charged?: unknown } | null)?.charged);
        return sum + (Number.isFinite(charged) && charged > 0 ? charged : 0);
      }, 0)
    : 0;
  return Math.max(Number.isFinite(total) && total > 0 ? total : 0, scenes);
}
export function jobCreditsCharged(job: Pick<ConnectorJob, 'creditsCharged' | 'billing'>): number {
  return Math.max(Number(job.creditsCharged ?? 0) || 0, billingCreditsCharged(job.billing));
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
    delivery_started_at=NULL, slot_wait_since=NULL WHERE id=?`).run(now, id);
  db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, storedFailCode(code));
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
/** SKIP OVERDUE render (2026-12-20 19.30): queued/waiting render yang
 * jam tayangnya lewat grace terminal 'skipped' — kredit Flow tidak
 * dibakar untuk slot terlewat, antrean fokus konten baru. In-flight
 * claimed/running tidak ditarik. Manual owner retry yang menghidupkan. */
export function skipOverdueConnectorJobs(now = Date.now()): number {
  return dbWork(db => {
    const rows = db.prepare(`UPDATE connector_job SET state='skipped', finished_at=?,
      claim_expires=NULL, lease_token=NULL, lease_owner=NULL, delivery_started_at=NULL, slot_wait_since=NULL
      WHERE state IN ('queued','waiting') AND due_at IS NOT NULL AND due_at<? RETURNING id`)
      .all(now, now - OVERDUE_GRACE_MS) as { id: string }[];
    for (const { id } of rows)
      db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, 'skipped_overdue');
    return rows.length;
  });
}
export function sweepExpiredConnectorJobs(now = Date.now()): number {
  try { skipOverdueConnectorJobs(now); } catch { /* claim guards still refuse overdue */ }
  return dbWork(db => {
    const lost = db.prepare(`SELECT id FROM connector_job WHERE
      (state='running' AND claim_expires<=?)
      OR (state IN ('queued','waiting') AND ${CHARGED_SQL})
      OR (state='claimed' AND claim_expires<=? AND ${CHARGED_SQL})`).all(now, now) as { id: string }[];
    for (const { id } of lost) failJobRow(db, id, 'render_interrupted', now);
    return lost.length;
  });
}

/**
 * Revoking a Flow slot stops its in-flight renders from ever posting: a
 * claimed/running job bound to the slot/account (or already recorded as
 * rendering on it) is marked failed for review (`account_slot_revoked`)
 * with its lease token cleared, so the connector's late heartbeat, wait,
 * fail, complete, and deliver are all refused and the finished video is
 * never enqueued. The physical render is not killed — it may finish in
 * the connector window — but its result cannot land. Queued/waiting jobs
 * are left for reconcile: they can still render on a newly bound active
 * slot, and a charged one is swept by the charged guard. Returns how many
 * jobs were stopped.
 */
export function revokeConnectorJobsForSlot(
  slot: { slotId?: string; accountRef?: string }, now = Date.now()): number {
  const accountRef = slot.accountRef?.trim().toLowerCase() || null;
  const slotId = slot.slotId?.trim() || null;
  if (!accountRef && !slotId) return 0;
  return dbWork(db => {
    const rows = db.prepare(`SELECT id FROM connector_job
      WHERE state IN ('claimed','running') AND (
        (? IS NOT NULL AND slot_id=?)
        OR (? IS NOT NULL AND (LOWER(slot_account_ref)=? OR LOWER(used_account_ref)=?))
      )`).all(slotId, slotId, accountRef, accountRef, accountRef) as { id: string }[];
    for (const { id } of rows) {
      db.prepare(`UPDATE connector_job SET state='failed', finished_at=?,
        claim_expires=NULL, lease_token=NULL, lease_owner=NULL,
        delivery_started_at=NULL, slot_wait_since=NULL
        WHERE id=? AND state IN ('claimed','running')`).run(now, id);
      db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)')
        .run(id, 'account_slot_revoked');
    }
    return rows.length;
  });
}

// ---- Connector payload allowlists ----
// Reports and billing arrive from a connector holding the shared token, so a
// compromised or buggy connector must not be able to park a cookie/session/
// token (or any foreign field) in the database and read it back later. Both
// payloads are rebuilt field by field from an allowlist before storage, and
// again on read, so rows written before this existed are cleaned on the way
// out. Free-text fields are capped and stripped of control characters; the
// only URL kept is a Flow project link on flow.google.com without credentials.
// Free text is secret-scrubbed, not just capped: a cookie/session/token
// pasted into problem/note/lastError/label/trigger/... is redacted here, on
// store and again on read of rows written before this existed.
const cleanText = (value: unknown, max: number): string | undefined =>
  sanitizeFreeText(value, max) ?? undefined;
const cleanCode = (value: unknown, max = 80): string | undefined => {
  const text = cleanText(value, max);
  if (!text || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(text)) return undefined;
  // A code/id is words, numbers, a UUID, or a short hex hash — never a
  // long letters+digits chunk (a token chunked by _ . : - included).
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return text;
  const segments = text.split(/[_.:-]+/).filter(Boolean);
  const ok = segments.every(segment =>
    segment.length <= 20 &&
    (/^[A-Za-z]+$/.test(segment) || /^\d+$/.test(segment) ||
      /^[0-9a-f]{12,16}$/i.test(segment) ||
      // A short hostname-like label only (vm1, sesi2): a mixed chunk
      // like abc12345 is a token chunk, never a code/id/trigger.
      /^[A-Za-z]{1,6}\d{1,2}$/.test(segment) ||
      /^\d{1,2}[A-Za-z]{1,6}$/.test(segment)));
  return ok ? text : undefined;
};
const SCAN_STATES = new Set(['ready', 'needs_login', 'no_project', 'credits_unreadable', 'age_restricted', 'scan_failed', 'disconnected', 'scan_timeout', 'scanning', 'done', 'timeout', 'cancelled', 'failed']);
const SCAN_REASONS = new Set(['needs_login', 'no_project', 'credits_not_shown', 'project_open_failed', 'no_account_button', 'chrome_unreachable', 'age_restricted', 'scan_timeout', 'scan_cancelled', 'scan_failed', 'no_flow_tab', 'resource_held', 'swap_only_held', 'rendering', 'posting', 'controlling', 'maintenance', 'scanning', 'refresh_throttled']);
const cleanScanState = (value: unknown): string | undefined =>
  typeof value === 'string' && SCAN_STATES.has(value) ? value : undefined;
const cleanScanReason = (value: unknown): string | undefined =>
  typeof value === 'string' && SCAN_REASONS.has(value) ? value : undefined;
const cleanScanProgress = (value: unknown) => {
  if (!isRecord(value)) return undefined;
  const state = typeof value.state === 'string' && ['scanning', 'done', 'timeout', 'cancelled', 'failed'].includes(value.state) ? value.state : undefined;
  if (!state) return undefined;
  const results = (Array.isArray(value.results) ? value.results.slice(0, 100) : []).flatMap(entry => {
    if (!isRecord(entry)) return [];
    return [pick([['authUser', cleanInt(entry.authUser, 1000)], ['account', cleanAccountRef(entry.account) ?? (entry.account === null ? null : undefined)],
      ['state', cleanScanState(entry.state)], ['reason', cleanScanReason(entry.reason) ?? (entry.reason === null ? null : undefined)]])];
  });
  return pick([['state', state], ['startedAt', cleanIsoDate(value.startedAt)], ['updatedAt', cleanIsoDate(value.updatedAt)],
    ['done', cleanInt(value.done, 1000)], ['total', value.total === null ? null : cleanInt(value.total, 1000)],
    ['currentAuthUser', value.currentAuthUser === null ? null : cleanInt(value.currentAuthUser, 1000)],
    ['currentAccount', cleanAccountRef(value.currentAccount) ?? (value.currentAccount === null ? null : undefined)],
    ['reason', cleanScanReason(value.reason) ?? (value.reason === null ? null : undefined)],
    ['results', results.length ? results : undefined]]);
};
// Auto-scan cadence state (connector/flow-scan-schedule.mjs): known
// states/reasons only, timestamps canonical, interval bounded.
const AUTO_SCAN_STATES = new Set(['scheduled', 'scanning', 'done', 'deferred', 'active-only']);
// Every-minute TikTok/Flow UI watch (connector/ui-watch.mjs): only hashes
// and timestamps cross to the server, never page structure or text.
const cleanUiWatchSide = (value: unknown) => isRecord(value) ? pick([
  ['hash', typeof value.hash === 'string' && /^[a-f0-9]{8}$/.test(value.hash) ? value.hash : undefined],
  ['at', cleanIsoDate(value.at)],
  ['changedAt', value.changedAt === null ? null : cleanIsoDate(value.changedAt)],
]) : null;
const cleanUiWatch = (value: unknown) => {
  if (!isRecord(value)) return undefined;
  return pick([
    ['everyMs', cleanInt(value.everyMs, 3_600_000)],
    ['heartbeat', isRecord(value.heartbeat) ? pick([
      ['at', cleanIsoDate(value.heartbeat.at)],
      ['state', typeof value.heartbeat.state === 'string' && ['scheduled','done','deferred'].includes(value.heartbeat.state) ? value.heartbeat.state : undefined],
      ['reason', cleanScanReason(value.heartbeat.reason) ?? (value.heartbeat.reason === null ? null : undefined)],
    ]) : undefined],
    ['windows', Array.isArray(value.windows) ? value.windows.slice(0, 12).flatMap(item => isRecord(item) ? [pick([
      ['profileId', cleanCode(item.profileId, 64)],
      ['flow', cleanUiWatchSide(item.flow)],
      ['tiktok', cleanUiWatchSide(item.tiktok)],
    ])] : []) : undefined],
  ]);
};
const cleanAutoScan = (value: unknown) => {
  if (!isRecord(value)) return undefined;
  const state = typeof value.state === 'string' && AUTO_SCAN_STATES.has(value.state) ? value.state : undefined;
  if (!state) return undefined;
  return pick([
    ['everyMs', cleanInt(value.everyMs, 3_600_000)],
    ['lastAt', value.lastAt === null ? null : cleanIsoDate(value.lastAt)],
    ['nextAt', value.nextAt === null ? null : cleanIsoDate(value.nextAt)],
    ['state', state],
    ['reason', cleanScanReason(value.reason) ?? (value.reason === null ? null : undefined)],
    ['oldestBalanceReadAt', value.oldestBalanceReadAt === null ? null : cleanIsoDate(value.oldestBalanceReadAt)],
    ['batchSize', cleanInt(value.batchSize, 64)],
    ['paceMs', cleanInt(value.paceMs, 60_000)],
    ['totalMemGb', typeof value.totalMemGb === 'number' && Number.isFinite(value.totalMemGb) && value.totalMemGb > 0 && value.totalMemGb <= 1024 ? Math.round(value.totalMemGb * 10) / 10 : undefined],
  ]);
};
const cleanBriefVersion = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*-v\d+$/.test(value.trim())
    ? value.trim() : undefined;
// Dates in a report are timestamps, not free text: only a parseable ISO
// date survives, re-emitted canonically.
const cleanIsoDate = (value: unknown): string | undefined => {
  // Shape-validated, not free-text scrubbed: the chunk scrubber would
  // redact an ISO timestamp's digit groups.
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})$/.test(value.trim())) {
    return undefined;
  }
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};
// Account problem/gate is a code from a known set, never free text.
const PROBLEM_CODES = new Set(['AGE_RESTRICTED', 'account_age_restricted',
  'flow_not_ready', 'flow_usage_limit', 'usage_limit', 'resting',
  'reauth_required', 'account_not_in_window', 'account_mismatch',
  'account_not_detected', 'account_switch_failed', 'unavailable']);
const cleanProblem = (value: unknown): string | undefined => {
  const text = cleanText(value, 60);
  if (!text) return undefined;
  return PROBLEM_CODES.has(text) ? text : 'problem';
};
// Worker lastError is a template: a known code, optionally posting:-prefixed.
const cleanLastError = (value: unknown): string | undefined => {
  const text = cleanText(value, 120);
  if (!text) return undefined;
  const posting = /^posting: ([a-z][a-z0-9_]{0,63})$/.exec(text);
  if (posting) return KNOWN_FAIL_CODES.has(posting[1]) ? text : 'posting: browser_post_failed';
  const bare = /^([a-z][a-z0-9_]{0,63})$/.exec(text);
  if (bare && KNOWN_FAIL_CODES.has(bare[1])) return text;
  const character = /^character: ([a-z][a-z0-9_]{0,63})$/.exec(text);
  if (character) return KNOWN_FAIL_CODES.has(character[1]) ? text : 'character: character_failed';
  // Storyboard failures keep their mapped code (audit 2026-12-21: the
  // prefix was not accepted, so every storyboard diagnosis collapsed
  // into connector_error and the gate/panel showed nothing useful).
  const storyboard = /^storyboard: ([a-z][a-z0-9_]{0,63})$/.exec(text);
  if (storyboard) return KNOWN_FAIL_CODES.has(storyboard[1]) ? text : 'storyboard: storyboard_failed';
  return 'connector_error';
};
const cleanAccountRef = (value: unknown): string | undefined =>
  plausibleAccountEmail(cleanText(value, 254));
// A TikTok username that may be stored: the platform shape, and never an
// opaque value wearing a username's clothes (digits interspersed with
// letters, or a very long bare run — see opaqueUsername).
const cleanUsername = (value: unknown): string | undefined => {
  const text = cleanText(value, 30)?.replace(/^@/, '');
  if (!text || !/^[A-Za-z0-9._]{2,24}$/.test(text)) return undefined;
  return opaqueUsername(text) ? undefined : text;
};
// Flow credit-refresh words are a template, not free text: a time
// ("11:21 AM", optionally "daily at …") or a short date ("Dec 1 at
// 3:49 PM"), exactly as Flow's panel phrases it. Anything else is dropped
// (refreshAt, the parsed instant, is the field the dashboard prefers).
const cleanRefresh = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().replace(/\s+/g, ' ');
  return /^(?:daily at )?\d{1,2}:\d{2}\s?(?:AM|PM)?$/i.test(text) ||
    /^[A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2}\s?(?:AM|PM)?$/.test(text)
    ? text : undefined;
};
const cleanRefreshKind = (value: unknown): string | undefined =>
  value === 'daily' || value === 'date' ? value : undefined;
// Maintenance item labels are canonical per check id, never supplied free
// text; the note stays owner-facing free text, secret-scrubbed.
const MAINTENANCE_LABELS: Record<string, string> = {
  chrome: 'Jendela Chrome connector',
  tiktok: 'Halaman upload TikTok Studio',
  flow: 'Google Flow',
  disk: 'Ruang disk connector',
  update: 'Versi connector',
};
const cleanMaintenanceLabel = (id: string): string => {
  if (id.startsWith('tiktok-page:')) return 'Halaman upload TikTok Studio';
  if (id.startsWith('tiktok:')) return 'Tampilan TikTok Studio';
  if (id.startsWith('flow:')) return 'Google Flow';
  return MAINTENANCE_LABELS[id] ?? 'Perawatan connector';
};
// Maintenance triggers are a known set, never free text/code-shaped.
const MAINTENANCE_TRIGGERS = new Set(['jadwal', 'resource-held', 'tiktok',
  'flow', 'tiktok+flow', 'flow+tiktok', 'manual']);
const cleanTrigger = (value: unknown): string | undefined => {
  const text = cleanText(value, 40);
  return text && MAINTENANCE_TRIGGERS.has(text) ? text : undefined;
};
const cleanNumber = (value: unknown, max = 10_000_000): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : undefined;
const cleanInt = (value: unknown, max = 1_000_000): number | undefined => {
  const number = cleanNumber(value, max);
  return number === undefined ? undefined : Math.trunc(number);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const pick = <T extends Record<string, unknown>>(entries: [string, unknown][]): T =>
  Object.fromEntries(entries.filter(([, value]) => value !== undefined)) as T;

export type SanitizedBilling = {
  charged?: number | null; estimated?: number; balanceAfter?: number; retakes?: number;
  account?: string; usedSlotId?: string; usedAccountRef?: string; usedFallback?: boolean;
  projectUrl?: string;
  scenes?: { charged?: number; estimated?: number; credits?: number; duration?: number; index?: number }[];
  qc?: { checked?: boolean; failed?: number[]; retaken?: number[] };
};

/** Allowlist for connector billing; foreign/secret fields are dropped. */
export function sanitizeConnectorBilling(input: unknown): SanitizedBilling | undefined {
  if (!isRecord(input)) return undefined;
  // Deep-scrub first (secret-named keys dropped at any depth, every string
  // free-text scrubbed, projectUrl reduced to origin+path), then rebuild
  // from the allowlist below. Runs on store and on read alike.
  const value = sanitizeSecretBearingValue(input) as Record<string, unknown>;
  const projectUrl = sanitizeFlowProjectUrl(value.projectUrl);
  const scenes = Array.isArray(value.scenes)
    ? value.scenes.slice(0, 20).flatMap(item => isRecord(item) ? [pick([
        ['charged', cleanNumber(item.charged)], ['estimated', cleanNumber(item.estimated)],
        ['credits', cleanNumber(item.credits)], ['duration', cleanNumber(item.duration, 3600)],
        ['index', cleanInt(item.index, 100)],
      ])] : [])
    : undefined;
  const qc = isRecord(value.qc) ? pick([
    ['checked', typeof value.qc.checked === 'boolean' ? value.qc.checked : undefined],
    ['failed', Array.isArray(value.qc.failed)
      ? value.qc.failed.slice(0, 20).flatMap(item => cleanInt(item, 100) ?? []) : undefined],
    ['retaken', Array.isArray(value.qc.retaken)
      ? value.qc.retaken.slice(0, 20).flatMap(item => cleanInt(item, 100) ?? []) : undefined],
  ]) : undefined;
  return pick([
    ['charged', value.charged === null ? null : cleanNumber(value.charged)],
    ['estimated', cleanNumber(value.estimated)],
    ['balanceAfter', cleanNumber(value.balanceAfter)],
    ['retakes', cleanNumber(value.retakes)],
    ['account', cleanAccountRef(value.account)],
    ['usedSlotId', cleanCode(value.usedSlotId, 160)],
    ['usedAccountRef', cleanAccountRef(value.usedAccountRef)],
    ['usedFallback', typeof value.usedFallback === 'boolean' ? value.usedFallback : undefined],
    ['projectUrl', projectUrl],
    ['scenes', scenes?.length ? scenes : undefined],
    ['qc', qc && Object.keys(qc).length ? qc : undefined],
  ]);
}

export type SanitizedConnectorReport = Record<string, unknown> & {
  machine?: string;
  profiles: Record<string, unknown>[];
  tiktok: { profileId: string; username: string; displayName?: string }[];
};

/** Allowlist for a connector status report; foreign/secret fields are dropped. */
export function sanitizeConnectorReport(value: unknown): SanitizedConnectorReport {
  // Deep-scrub first, allowlist second: secret free-text (problem, note,
  // lastError, label, displayName, trigger, reason, ...) and any URL query
  // are redacted/stripped on store and on read of older rows alike.
  const raw = (isRecord(value)
    ? sanitizeSecretBearingValue(value) : {}) as Record<string, unknown>;
  const profiles = (Array.isArray(raw.profiles) ? raw.profiles.slice(0, 50) : []).flatMap(item => {
    if (!isRecord(item)) return [];
    const accounts = (Array.isArray(item.accounts) ? item.accounts.slice(0, 100) : []).flatMap(entry => {
      if (!isRecord(entry)) return [];
      const account = cleanAccountRef(entry.account);
      if (!account) return [];
      return [pick([
        ['authUser', cleanInt(entry.authUser, 1000)],
        ['account', account],
        ['credits', entry.credits === null ? null : cleanNumber(entry.credits)],
        ['creditsReadAt', cleanIsoDate(entry.creditsReadAt)],
        ['refresh', cleanRefresh(entry.refresh)],
        ['refreshKind', cleanRefreshKind(entry.refreshKind)],
        ['refreshAt', cleanIsoDate(entry.refreshAt)],
        ['gate', cleanProblem(entry.gate)],
        ['problem', cleanProblem(entry.problem)],
        ['scanState', cleanScanState(entry.scanState)],
        ['scanReason', cleanScanReason(entry.scanReason)],
        ['scannedAt', cleanIsoDate(entry.scannedAt)],
        ['resting', typeof entry.resting === 'boolean' ? entry.resting : undefined],
        ['restingUntil', cleanInt(entry.restingUntil, Number.MAX_SAFE_INTEGER)],
      ])];
    });
    const tiktok = isRecord(item.tiktok) ? pick([
      ['username', cleanUsername(item.tiktok.username)],
      ['displayName', cleanText(item.tiktok.displayName, 80)],
      ['loggedIn', typeof item.tiktok.loggedIn === 'boolean' ? item.tiktok.loggedIn : undefined],
    ]) : item.tiktok === null ? null : undefined;
    return [pick([
      ['id', cleanCode(item.id, 80)],
      ['status', cleanCode(item.status, 40)],
      ['credits', item.credits === null ? null : cleanNumber(item.credits)],
      ['creditsReadAt', cleanIsoDate(item.creditsReadAt)],
      ['account', cleanAccountRef(item.account) ?? (item.account === null ? null : undefined)],
      ['lastSeen', cleanIsoDate(item.lastSeen)],
      ['scanState', cleanScanState(item.scanState)],
      ['scanReason', cleanScanReason(item.scanReason)],
      ['scannedAt', cleanIsoDate(item.scannedAt)],
      ['scanProgress', cleanScanProgress(item.scanProgress)],
      ['chromeDeadSince', cleanIsoDate(item.chromeDeadSince)],
      ['chromeDeadReason', cleanCode(item.chromeDeadReason, 40)],
      ['chromeReopenNextAt', cleanInt(item.chromeReopenNextAt, Number.MAX_SAFE_INTEGER)],
      ['accounts', accounts.length ? accounts : undefined],
      ['tiktok', tiktok && (tiktok === null || Object.keys(tiktok).length) ? tiktok : undefined],
    ])];
  });
  const tiktok = (Array.isArray(raw.tiktok) ? raw.tiktok.slice(0, 50) : []).flatMap(item => {
    if (!isRecord(item)) return [];
    const profileId = cleanCode(item.profileId, 80);
    const username = cleanUsername(item.username);
    if (!profileId || !username) return [];
    return [{ profileId, username, ...(cleanText(item.displayName, 80)
      ? { displayName: cleanText(item.displayName, 80) } : {}) }];
  });
  const signedOut = (Array.isArray(raw.signedOut) ? raw.signedOut.slice(0, 100) : []).flatMap(item => {
    if (!isRecord(item) || (item.kind !== 'flow' && item.kind !== 'tiktok')) return [];
    const account = item.kind === 'flow' ? cleanAccountRef(item.account) : cleanUsername(item.account);
    if (!account) return [];
    return [pick([
      ['kind', item.kind], ['profileId', cleanCode(item.profileId, 80)],
      ['account', account], ['since', cleanIsoDate(item.since)],
    ])];
  });
  const maintenanceItems = (list: unknown) => (Array.isArray(list) ? list.slice(0, 50) : []).flatMap(item => {
    if (!isRecord(item)) return [];
    const id = cleanCode(item.id, 80);
    const state = ['ok', 'repaired', 'adapted', 'failed'].includes(String(item.state))
      ? String(item.state) : undefined;
    if (!id || !state) return [];
    return [pick([
      ['id', id], ['label', cleanMaintenanceLabel(id)], ['state', state],
      ['note', cleanText(item.note, 300)], ['at', cleanIsoDate(item.at)],
    ])];
  });
  const maintenance = isRecord(raw.maintenance) ? pick([
    ['at', raw.maintenance.at === null ? null : cleanIsoDate(raw.maintenance.at)],
    ['trigger', raw.maintenance.trigger === null ? null : cleanTrigger(raw.maintenance.trigger)],
    ['items', maintenanceItems(raw.maintenance.items)],
    ['events', maintenanceItems(raw.maintenance.events).slice(0, 30)],
  ]) : undefined;
  const worker = isRecord(raw.worker) ? pick([
    ['running', typeof raw.worker.running === 'boolean' ? raw.worker.running : undefined],
    ['configured', typeof raw.worker.configured === 'boolean' ? raw.worker.configured : undefined],
    ['renderer', typeof raw.worker.renderer === 'boolean' ? raw.worker.renderer : undefined],
    ['busy', typeof raw.worker.busy === 'boolean' ? raw.worker.busy : undefined],
    ['posting', typeof raw.worker.posting === 'boolean' ? raw.worker.posting : undefined],
    ['controlling', typeof raw.worker.controlling === 'boolean' ? raw.worker.controlling : undefined],
    ['maintenance', typeof raw.worker.maintenance === 'boolean' ? raw.worker.maintenance : undefined],
    // Why storyboard stills cannot claim on this machine right now
    // (scanning/maintenance/...), known codes only: a ready-looking
    // machine whose storyboard gate is closed must say so (2026-12-21).
    ['storyboardBlocked', ['no_pilot','no_window','scanning','posting','controlling','maintenance','restart_pending']
      .includes(String(raw.worker.storyboardBlocked)) ? String(raw.worker.storyboardBlocked) : undefined],
    ['lastError', raw.worker.lastError === null ? null : cleanLastError(raw.worker.lastError)],
    ['handled', cleanInt(raw.worker.handled)],
    ['failed', cleanInt(raw.worker.failed)],
    ['posted', cleanInt(raw.worker.posted)],
  ]) : undefined;
  const resources = normalizeConnectorResources(raw.resources);
  // Self-update lane state: known states only, releases as ints, note scrubbed.
  const update = isRecord(raw.update) && ['waiting','checking','downloading','restarting','waiting_idle','failed','diverged','current','off'].includes(String(raw.update.state))
    ? pick([
      ['state', String(raw.update.state)],
      ['at', cleanIsoDate(raw.update.at)],
      ['fromRelease', cleanInt(raw.update.fromRelease, 9_999_999_999)],
      ['toRelease', cleanInt(raw.update.toRelease, 9_999_999_999)],
      ['note', cleanText(raw.update.note, 160)],
    ]) : undefined;
  return pick([
    ['ok', typeof raw.ok === 'boolean' ? raw.ok : undefined],
    ['online', typeof raw.online === 'boolean' ? raw.online : undefined],
    // Machine name from the RAW value, not the deep-scrubbed one: a
    // token-shaped name scrubs to the redaction label, which would then
    // sanitise into a plausible-looking shared machine name.
    ['machine', safeMachineName(isRecord(value) ? value.machine : undefined)],
    ['version', isRecord(value) && typeof value.version === 'string' && /^[0-9a-f]{12,16}$/i.test(value.version) ? value.version : undefined],
    ['release', cleanInt(raw.release, 9_999_999_999)],
    ['briefVersion', cleanBriefVersion(isRecord(value) ? value.briefVersion : undefined)],
    ['screen', typeof raw.screen === 'boolean' ? raw.screen : undefined],
    ['profiles', profiles],
    ['tiktok', tiktok],
    ['signedOut', signedOut.length ? signedOut : undefined],
    ['maintenance', maintenance],
    ['worker', worker && Object.keys(worker).length ? worker : undefined],
    ['resources', resources ?? undefined],
    ['update', update && Object.keys(update).length ? update : undefined],
    ['autoScan', cleanAutoScan(raw.autoScan)],
    ['uiWatch', cleanUiWatch(raw.uiWatch)],
  ]) as SanitizedConnectorReport;
}

// Stores what Flow really charged, next to the estimate it was checked against. The charged figure is Flow's own
// number and is never recomputed here; it is kept even if the delivery is refused afterwards, because the credits
// were spent the moment the video rendered. The recorded charge never goes
// down: a later billing report without a charge must not erase the proof
// that credits were spent (the charged guards above rely on it).
type SlotConstraintRow = { slot_id: string | null; slot_account_ref: string | null;
  slot_allow_fallback: number | null; slot_fallbacks: string | null };
/**
 * Validates a reported final account against the job's own constraint: it
 * must be the active slot, or a listed fallback while fallback was allowed;
 * the derived used_fallback comes from that match, never from the caller.
 * Legacy jobs without a constraint keep recording the pool account. Returns
 * false for an account the constraint does not allow.
 */
function validateUsedSlot(row: SlotConstraintRow, slotId: string | undefined,
  accountRef: string | undefined, usedFallback: boolean | undefined):
  { slotId: string | null; accountRef: string | null; fallback: boolean } | false {
  if (!row.slot_id && !row.slot_account_ref) {
    return { slotId: slotId ?? null, accountRef: accountRef ?? null, fallback: usedFallback === true };
  }
  const matches = (candidateSlot: string | null, candidateAccount: string | null) =>
    (!slotId || slotId === candidateSlot) && (!accountRef || accountRef === candidateAccount?.toLowerCase()) &&
    (slotId === candidateSlot || accountRef === candidateAccount?.toLowerCase());
  if (matches(row.slot_id, row.slot_account_ref)) {
    return { slotId: row.slot_id, accountRef: row.slot_account_ref?.toLowerCase() ?? null, fallback: false };
  }
  let fallbacks: { slotId?: unknown; accountRef?: unknown }[] = [];
  try {
    const parsed = row.slot_fallbacks ? JSON.parse(row.slot_fallbacks) as unknown : [];
    if (Array.isArray(parsed)) fallbacks = parsed as typeof fallbacks;
  } catch { fallbacks = []; }
  const fallback = row.slot_allow_fallback === 1 ? fallbacks.find(item =>
    typeof item?.slotId === 'string' && typeof item?.accountRef === 'string' &&
    matches(item.slotId, item.accountRef)) : undefined;
  if (!fallback) return false;
  return { slotId: fallback.slotId as string,
    accountRef: (fallback.accountRef as string).toLowerCase(), fallback: true };
}

export function recordBilling(id: string, billing: unknown, guard?: LeaseGuard, now = Date.now()) {
  // Only the allowlisted shape is ever stored, whoever the caller is: a
  // cookie/session/token riding along in the payload is dropped here, not
  // trusted to have been stripped by the route.
  const clean = sanitizeConnectorBilling(billing);
  if (!clean) return false;
  // The charge is the total or the per-scene sum, whichever is larger: a
  // billing of {charged:0, scenes:[{charged:48}]} has spent 48 credits.
  const charged = billingCreditsCharged(clean);
  const estimated = typeof clean.estimated === 'number' ? clean.estimated : null;
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state, credits_charged, billing, slot_id, slot_account_ref,
        slot_allow_fallback, slot_fallbacks, lease_token, claim_expires
        FROM connector_job WHERE id=?`).get(id) as (SlotConstraintRow & {
          state: string; credits_charged: number | null; billing: string | null;
          lease_token: string | null; claim_expires: number | null }) | undefined;
      // A terminal job's billing is history: it is never rewritten, and the
      // charge never goes down, so the charged guards cannot be erased.
      if (!row || row.state === 'done' || row.state === 'failed' ||
          (guard !== undefined && ((row.state !== 'claimed' && row.state !== 'running') ||
            !leaseMatches(row, guard, now)))) {
        db.exec('ROLLBACK'); return false;
      }
      // A final account the slot constraint refuses must not ride into the
      // stored billing either, or the audit JSON would contradict the
      // used_* columns recordSlotUse validated.
      const stored: SanitizedBilling = { ...clean };
      if (stored.usedSlotId || stored.usedAccountRef) {
        const validated = validateUsedSlot(row, cleanCode(stored.usedSlotId, 160),
          cleanAccountRef(stored.usedAccountRef), stored.usedFallback);
        if (!validated) {
          delete stored.usedSlotId; delete stored.usedAccountRef; delete stored.usedFallback;
        } else if (row.slot_id || row.slot_account_ref) {
          stored.usedSlotId = validated.slotId ?? undefined;
          stored.usedAccountRef = validated.accountRef ?? undefined;
          stored.usedFallback = validated.fallback;
        }
      }
      let previousBilling: unknown = null;
      try { previousBilling = row.billing ? JSON.parse(row.billing) : null; } catch { /* damaged blob */ }
      const previous = jobCreditsCharged({ creditsCharged: row.credits_charged, billing: previousBilling });
      const lease = leaseSql(guard, now);
      const changed = db.prepare(`UPDATE connector_job SET
        credits_charged=CASE WHEN COALESCE(credits_charged,0)>=? THEN credits_charged ELSE ? END,
        credits_estimated=COALESCE(?, credits_estimated),
        billing=CASE WHEN ? THEN billing ELSE ? END
        WHERE id=? AND state NOT IN ('done','failed')${lease.sql}`)
        .run(charged, charged, estimated, previous > charged ? 1 : 0,
          JSON.stringify(stored), id, ...lease.params).changes === 1;
      db.exec(changed ? 'COMMIT' : 'ROLLBACK');
      return changed;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

export function createConnectorJob(draftId: string, duration: number, resolution: string, profileIds: string[]) {
  const job = { id: randomUUID(), draftId, duration, resolution, profileIds };
  dbWork(db => db.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at)
    VALUES(?,?,?,?,?,'queued',?)`).run(job.id, job.draftId, job.duration, job.resolution, JSON.stringify(job.profileIds), Date.now()));
  return job;
}

export function ensureConnectorJob(draftId: string, duration: number, resolution: string, profileIds: string[]) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare("SELECT id FROM connector_job WHERE draft_id=? AND state IN ('queued','claimed','running','waiting','done','skipped') ORDER BY created_at LIMIT 1").get(draftId) as {id:string}|undefined;
      if (existing) { db.exec('COMMIT'); return getConnectorJob(existing.id); }
      const job = {id:randomUUID(),draftId,duration,resolution,profileIds};
      db.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at) VALUES(?,?,?,?,?,'queued',?)`).run(job.id,draftId,duration,resolution,JSON.stringify(profileIds),Date.now());
      db.exec('COMMIT');
      return job;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* closed */ } throw error; }
  });
}

export function ensureScheduledConnectorJob(draftId:string,duration:number,resolution:string,profileIds:string[],dueAt:number){
  return dbWork(db=>{
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing=db.prepare("SELECT id FROM connector_job WHERE draft_id=? AND state IN ('queued','claimed','running','waiting','done','skipped') ORDER BY created_at LIMIT 1").get(draftId) as {id:string}|undefined;
      if(existing){db.prepare('UPDATE connector_job SET due_at=? WHERE id=? AND state=\'queued\'').run(dueAt,existing.id);db.exec('COMMIT');return getConnectorJob(existing.id)}
      const job={id:randomUUID(),draftId,duration,resolution,profileIds};
      db.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at,due_at) VALUES(?,?,?,?,?,'queued',?,?)`).run(job.id,draftId,duration,resolution,JSON.stringify(profileIds),Date.now(),dueAt);
      db.exec('COMMIT');
      return {...job,dueAt};
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* closed */ } throw error; }
  });
}

/**
 * Regenerate a QC-held finished video: atomically supersede the held
 * direct post (media cleared, so it can never be approved/posted later)
 * and queue a fresh render carrying the QC reason as its repair note.
 * Refuses when there is no QC-held post or a render is already live, so
 * double-clicks and approve/regenerate races cannot double-post.
 */
export function regenerateHeldConnectorJob(draftId: string, duration: number, resolution: string,
  dueAt: number, now = Date.now()) {
  return dbWork(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS direct_job(id TEXT PRIMARY KEY, account TEXT, caption TEXT, due INTEGER,
      duration REAL, state TEXT, media BLOB, publish_id TEXT, next_check INTEGER DEFAULT 0, draft_id TEXT, open_id TEXT);
      CREATE TABLE IF NOT EXISTS direct_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL, log_id TEXT);`);
    db.exec('BEGIN IMMEDIATE');
    try {
      const held = db.prepare(`SELECT j.id, e.log_id FROM direct_job j JOIN direct_job_error e ON e.id=j.id
        WHERE j.draft_id=? AND j.state='review' AND e.code='qc_failed' AND j.media IS NOT NULL
        ORDER BY j.due DESC LIMIT 1`).get(draftId) as { id: string; log_id: string | null } | undefined;
      const live = db.prepare(`SELECT id FROM connector_job WHERE draft_id=?
        AND state IN ('queued','claimed','running','waiting') LIMIT 1`).get(draftId);
      if (!held || live) { db.exec('ROLLBACK'); return undefined; }
      const reason = cleanText(held.log_id, 600) ?? 'QC produk belum terverifikasi.';
      const superseded = db.prepare(`UPDATE direct_job SET state='superseded', media=NULL, lease_token=NULL
        WHERE id=? AND state='review'`).run(held.id).changes === 1;
      if (!superseded) { db.exec('ROLLBACK'); return undefined; }
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
        .run(held.id, 'qc_regenerated', reason.slice(0, 600));
      const job = { id: randomUUID(), draftId, duration, resolution, profileIds: [] as string[] };
      db.prepare(`INSERT INTO connector_job(id,draft_id,duration,resolution,profile_ids,state,created_at,due_at,repair_note)
        VALUES(?,?,?,?,?,'queued',?,?,?)`)
        .run(job.id, draftId, duration, resolution, '[]', now, dueAt, reason.slice(0, 600));
      db.exec('COMMIT');
      return { ...job, dueAt, repairNote: reason, supersededPostId: held.id };
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

// Atomically hands the oldest queued job (or one whose claim expired before it started rendering) to exactly one caller.
// A job goes `running` with its first heartbeat, which the connector sends right before Flow may spend credits. One
// that stops heartbeating while running (PC switched off, connector restarted mid-render) may already have cost
// credits, so it is NOT rendered again by itself: it fails as render_interrupted and waits for "Coba lagi".
// A video is rendered as soon as a Flow account can pay for it, up to RENDER_AHEAD_MS before it is posted; the
// soonest post goes first.
export { RENDER_AHEAD_MS };
// One random token per claim, rotated on every (re)claim: the previous
// owner's token stops matching the row the moment another connector takes
// the job, so its late heartbeat/wait/fail/deliver are all refused.
const newLeaseToken = () => randomBytes(32).toString('base64url');
export type RenderProvenance = { machine?: string; release?: number; hash?: string; briefVersion?: string };
const provenanceValues = (owner?: string, provenance?: RenderProvenance) => [
  safeMachineName(provenance?.machine ?? owner) ?? null,
  typeof provenance?.release === 'number' && Number.isInteger(provenance.release) && provenance.release > 0
    ? Math.min(provenance.release, 9_999_999_999) : null,
  typeof provenance?.hash === 'string' && /^[0-9a-f]{12,16}$/i.test(provenance.hash) ? provenance.hash : null,
  cleanBriefVersion(provenance?.briefVersion) ?? null,
] as const;
export function claimConnectorJob(now = Date.now(), owner?: string, provenance?: RenderProvenance) {
  sweepExpiredConnectorJobs(now);
  const leaseToken = newLeaseToken();
  const row = dbWork(db => db.prepare(`UPDATE connector_job SET state='claimed', started_at=COALESCE(started_at,?), claim_expires=?,
      lease_token=?, lease_owner=?, render_machine=?, render_release=?, render_hash=?, render_brief=?, delivery_started_at=NULL
    WHERE id=(SELECT id FROM connector_job WHERE (state='queued' OR (state='claimed' AND claim_expires<=?))
      AND (due_at IS NULL OR (due_at<=? AND due_at>=?)) AND NOT ${CHARGED_SQL}
    ORDER BY COALESCE(due_at, created_at), created_at LIMIT 1) RETURNING *`)
    .get(now, now + CLAIM_MS, leaseToken, safeMachineName(owner) ?? null, ...provenanceValues(owner, provenance), now, now + RENDER_AHEAD_MS, now - OVERDUE_GRACE_MS) as Row | undefined);
  return row ? { ...toJob(row), leaseToken } : undefined;
}

/** Whether this token currently owns the job's lease (claimed/running, unexpired). */
export function verifyConnectorLease(id: string, leaseToken: string | null | undefined, now = Date.now()) {
  if (typeof leaseToken !== 'string' || !leaseToken) return false;
  return dbWork(db => !!db.prepare(`SELECT 1 FROM connector_job WHERE id=? AND state IN ('claimed','running')
    AND lease_token IS NOT NULL AND lease_token=? AND claim_expires>?`).get(id, leaseToken, now));
}
/** Whether this token is the one the job's last claim issued, whatever the state/expiry (idempotent deliver). */
export function connectorLeaseTokenMatches(id: string, leaseToken: string | null | undefined) {
  if (typeof leaseToken !== 'string' || !leaseToken) return false;
  return dbWork(db => !!db.prepare(`SELECT 1 FROM connector_job WHERE id=?
    AND lease_token IS NOT NULL AND lease_token=?`).get(id, leaseToken));
}

// Keeps a running job alive: without this the claim expires and another connector may take the job over.
export function heartbeatConnectorJob(id: string, now = Date.now(), guard?: LeaseGuard) {
  const lease = leaseSql(guard, now);
  return dbWork(db => db.prepare(`UPDATE connector_job SET state='running', claim_expires=?
      WHERE id=? AND state IN ('claimed','running')${lease.sql}`)
    .run(now + CLAIM_MS, id, ...lease.params).changes === 1);
}

export function completeConnectorJob(id: string, now = Date.now(), guard?: LeaseGuard) {
  const lease = leaseSql(guard, now);
  return dbWork(db => db.prepare(`UPDATE connector_job SET state='done', finished_at=?, claim_expires=NULL,
      delivery_started_at=NULL WHERE id=? AND state IN ('claimed','running')${lease.sql}`)
    .run(now, id, ...lease.params).changes === 1);
}

// Delivering is claimed atomically too: only the lease owner may start, and
// only one delivery of a job runs at a time. The marker (and a lease long
// enough for assembling) is taken in one UPDATE; a marker older than the
// stale bound belongs to a delivery that died with its server process, so
// the owner may start again. Combined with the deterministic direct-job id
// in connector-deliver, a concurrent or repeated deliver cannot enqueue the
// post twice.
export const DELIVERY_STALE_MS = 15 * 60_000;
export function beginConnectorDelivery(id: string, guard: LeaseGuard, now = Date.now()):
  'started' | 'busy' | 'lease_lost' {
  const lease = leaseSql(guard, now);
  return dbWork(db => {
    const changed = db.prepare(`UPDATE connector_job SET delivery_started_at=?,
        claim_expires=MAX(COALESCE(claim_expires,0), ?)
      WHERE id=? AND state IN ('claimed','running')
        AND (delivery_started_at IS NULL OR delivery_started_at<=?)${lease.sql}`)
      .run(now, now + DELIVERY_STALE_MS, id, now - DELIVERY_STALE_MS, ...lease.params).changes === 1;
    if (changed) return 'started';
    return verifyConnectorLease(id, guard.leaseToken, now) ? 'busy' : 'lease_lost';
  });
}
/** Releases the delivery marker after a failed delivery, so the owner can retry. */
export function endConnectorDelivery(id: string, guard?: LeaseGuard) {
  return dbWork(db => db.prepare(`UPDATE connector_job SET delivery_started_at=NULL WHERE id=?
      AND state IN ('claimed','running')${guard === undefined ? '' : ' AND lease_token IS NOT NULL AND lease_token=?'}`)
    .run(id, ...(guard === undefined ? [] : [typeof guard.leaseToken === 'string' ? guard.leaseToken : ''])).changes === 1);
}

// A job failed as render_interrupted (its connector restarted, or could not reach the server for a while) may still
// have its paid clips on the connector, which sends them again by itself. When they arrive the job is taken back,
// unless the owner already asked for a new render of the same draft ("Coba lagi"): then the late clips are refused.
export function reviveInterruptedJob(id: string, now = Date.now(), guard?: LeaseGuard) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const job = db.prepare(`SELECT j.draft_id, j.lease_token FROM connector_job j JOIN connector_job_error e ON e.id=j.id
        WHERE j.id=? AND j.state='failed' AND e.code='render_interrupted'`).get(id) as
        { draft_id: string; lease_token: string | null } | undefined;
      // Late paid clips are taken back only from the connector whose claim
      // was interrupted: its token still matches (expiry does not matter
      // here), a reclaimed job's old token does not.
      if (guard !== undefined && (typeof guard.leaseToken !== 'string' || !guard.leaseToken ||
          job?.lease_token !== guard.leaseToken)) { db.exec('ROLLBACK'); return false; }
      const other = job && db.prepare(`SELECT 1 FROM connector_job WHERE draft_id=? AND id<>? AND state IN ('queued','claimed','running','waiting','done','skipped') LIMIT 1`)
        .get(job.draft_id, id);
      if (!job || other) { db.exec('ROLLBACK'); return false; }
      db.prepare(`UPDATE connector_job SET state='running', finished_at=NULL, claim_expires=?,
        delivery_started_at=NULL WHERE id=?`).run(now + CLAIM_MS, id);
      db.prepare('DELETE FROM connector_job_error WHERE id=?').run(id);
      db.exec('COMMIT');
      return true;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

export function failConnectorJob(id: string, code: string, now = Date.now(), guard?: LeaseGuard) {
  const lease = leaseSql(guard, now);
  return dbWork(db => {
    if (db.prepare(`UPDATE connector_job SET state='failed', finished_at=?, claim_expires=NULL,
        delivery_started_at=NULL WHERE id=? AND state IN ('claimed','running')${lease.sql}`)
      .run(now, id, ...lease.params).changes !== 1) return false;
    db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, storedFailCode(code));
    return true;
  });
}

export function getConnectorJob(id: string) {
  const row = dbWork(db => db.prepare(select + ' WHERE j.id=?').get(id)) as Row | undefined;
  return row ? toJob(row) : undefined;
}

// Status/health reads sweep too (throttled), not only connector polls: with
// every connector dead, a dashboard read still fails an expired running
// render for review instead of showing it `running` forever.
const sweepHolder = globalThis as typeof globalThis & { __asikoJobSweepAt?: number };
export function sweepOnRead(now = Date.now(), throttleMs = 15_000): number {
  if (now - (sweepHolder.__asikoJobSweepAt ?? 0) < throttleMs) return 0;
  sweepHolder.__asikoJobSweepAt = now;
  try { return sweepExpiredConnectorJobs(now); } catch { return 0; }
}

export function listConnectorJobs(limit = 50) {
  sweepOnRead();
  return (dbWork(db => db.prepare(select + ' ORDER BY j.created_at DESC LIMIT ?').all(limit)) as Row[]).map(toJob);
}

/** Every job of the given drafts, however old: a global LIMIT would let a
 * paid failed render fall out of the scheduler's view and be paid again. */
export function listConnectorJobsForDrafts(draftIds: string[]) {
  sweepOnRead();
  const ids = [...new Set(draftIds)].slice(0, 500);
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  return (dbWork(db => db.prepare(select + ` WHERE j.draft_id IN (${marks}) ORDER BY j.created_at DESC`).all(...ids)) as Row[]).map(toJob);
}

export type JobSlotConstraint = {
  slotId: string; accountRef: string; businessProfileId: string;
  machine?: string; profileRef?: string;
  allowFallback: boolean;
  fallbackSlots: { slotId: string; accountRef: string; machine?: string; profileRef?: string }[];
};

/** Attaches the active-slot constraint chosen at claim time to a claimed job. */
export function attachSlotConstraint(id: string, constraint: JobSlotConstraint, guard?: LeaseGuard, now = Date.now()) {
  const lease = leaseSql(guard, now);
  return dbWork(db => db.prepare(`UPDATE connector_job SET slot_id=?, slot_account_ref=?,
    slot_business_profile_id=?, slot_machine=?, slot_profile_ref=?,
    slot_allow_fallback=?, slot_fallbacks=?,
    used_slot_id=NULL, used_account_ref=NULL, used_fallback=NULL
    WHERE id=? AND state='claimed'${lease.sql}`).run(constraint.slotId, constraint.accountRef,
    constraint.businessProfileId, constraint.machine ?? null, constraint.profileRef ?? null,
    constraint.allowFallback ? 1 : 0,
    JSON.stringify(constraint.fallbackSlots), id, ...lease.params).changes === 1);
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
  if (!['active_flow_slot_insufficient', 'active_flow_slot_not_ready', 'flow_balance_wait', 'brief_invalid',
    'slot_constraint_invalid', 'draft_not_found'].includes(code)) {
    return SLOT_WAIT_RETRY_MS;
  }
  return SLOT_WAIT_BACKOFF_MS[Math.min(Math.max(attempts, 1), SLOT_WAIT_BACKOFF_MS.length) - 1];
}
export type WaitAttestation = { charged?: unknown; billing?: unknown;
  // Present (even null) on a connector wait: the lease token must match and
  // be unexpired. Absent only on internal server parks.
  leaseToken?: string | null };
export function waitOrFailChargedConnectorJob(
  id: string, code: string, constraint?: JobSlotConstraint, businessProfileId?: string, now = Date.now(),
  attestation?: WaitAttestation,
): 'waiting' | 'failed' | false {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state, credits_charged, billing, slot_wait_attempts,
          lease_token, claim_expires
        FROM connector_job WHERE id=?`).get(id) as
        { state: string; credits_charged: number | null; billing: string | null; slot_wait_attempts: number | null;
          lease_token: string | null; claim_expires: number | null } | undefined;
      if (!row || (row.state !== 'claimed' && row.state !== 'running')) { db.exec('ROLLBACK'); return false; }
      // Only the current lease owner may park its job: a previous owner
      // whose claim expired and was reclaimed is refused, whatever it attests.
      if ('leaseToken' in (attestation ?? {}) &&
          !leaseMatches(row, { leaseToken: attestation?.leaseToken }, now)) {
        db.exec('ROLLBACK'); return false;
      }
      // Billing forwarded with the wait is recorded (allowlisted) in the same
      // transaction, so a charge the server had not seen yet can never be
      // parked past: it makes the job terminal/review below.
      const forwarded = attestation?.billing !== undefined
        ? sanitizeConnectorBilling(attestation.billing) : undefined;
      // What the connector itself attests it spent, from whichever field
      // carries it: the explicit figure, the billing total, or the scenes.
      const attestedCharged = Math.max(
        typeof attestation?.charged === 'number' && Number.isFinite(attestation.charged)
          ? attestation.charged : 0,
        billingCreditsCharged(forwarded));
      if (forwarded) {
        const charged = billingCreditsCharged(forwarded);
        const previousCharged = jobCreditsCharged({
          creditsCharged: row.credits_charged,
          billing: (() => { try { return row.billing ? JSON.parse(row.billing) : null; } catch { return null; } })(),
        });
        db.prepare(`UPDATE connector_job SET
          credits_charged=CASE WHEN COALESCE(credits_charged,0)>=COALESCE(?,0) THEN credits_charged ELSE ? END,
          credits_estimated=COALESCE(?, credits_estimated),
          billing=CASE WHEN ? THEN billing ELSE ? END WHERE id=?`)
          .run(charged, charged,
            typeof forwarded.estimated === 'number' ? forwarded.estimated : null,
            previousCharged > (charged ?? 0) ? 1 : 0,
            JSON.stringify(forwarded), id);
        row.credits_charged = Math.max(row.credits_charged ?? 0, charged) || row.credits_charged;
        if (previousCharged <= charged) row.billing = JSON.stringify(forwarded);
      }
      // A positive attestation from ANY state is terminal/review, even
      // without a billing object and even from `claimed`: credits may have
      // left the account, so the job must never park and render again.
      if (attestedCharged > 0 && !forwarded) {
        db.prepare(`UPDATE connector_job SET
          credits_charged=CASE WHEN COALESCE(credits_charged,0)>=? THEN credits_charged ELSE ? END,
          billing=CASE WHEN billing IS NULL THEN ? ELSE billing END WHERE id=?`)
          .run(attestedCharged, attestedCharged, JSON.stringify({ charged: attestedCharged }), id);
        row.credits_charged = Math.max(row.credits_charged ?? 0, attestedCharged);
      }
      if (rowCharged(row)) { failJobRow(db, id, 'render_interrupted', now); db.exec('COMMIT'); return 'failed'; }
      // A `running` job may already have spent credits the server has not
      // recorded. It may only park with an explicit charged:0 attestation
      // AND the billing forwarded with it; without both it fails terminally
      // for review instead of waiting to render (and spend) again. A merely
      // `claimed` job has not started rendering, so it parks as before.
      // An explicit charged:0 from the lease owner is enough on its own
      // (flow_not_ready / usage-limit after the heartbeat spent nothing and
      // usually has no billing to forward); a forwarded billing that itself
      // attests zero counts too. Anything else from `running` may already
      // have spent credits the server has not recorded.
      const attestedZero = attestedCharged === 0 &&
        (attestation?.charged === 0 || forwarded?.charged === 0);
      if (row.state === 'running' && !attestedZero) {
        failJobRow(db, id, 'render_interrupted', now); db.exec('COMMIT'); return 'failed';
      }
      // Keep the zero attestation on the row when no billing was forwarded,
      // so the parked job itself proves nothing was spent.
      if (attestedZero && !forwarded && !row.billing) {
        db.prepare('UPDATE connector_job SET billing=? WHERE id=? AND billing IS NULL')
          .run(JSON.stringify({ charged: 0 }), id);
      }
      const attempts = (row.slot_wait_attempts ?? 0) + 1;
      const retryAt = now + slotWaitRetryMs(code, attempts);
      if (constraint) {
        db.prepare(`UPDATE connector_job SET state='waiting', claim_expires=?, lease_token=NULL,
          lease_owner=NULL, delivery_started_at=NULL, slot_id=?,
          slot_account_ref=?, slot_business_profile_id=?, slot_machine=?, slot_profile_ref=?,
          slot_allow_fallback=?, slot_fallbacks=?, slot_wait_attempts=?,
          slot_wait_since=COALESCE(slot_wait_since,?)
          WHERE id=?`).run(retryAt, constraint.slotId, constraint.accountRef,
          constraint.businessProfileId, constraint.machine ?? null, constraint.profileRef ?? null,
          constraint.allowFallback ? 1 : 0, JSON.stringify(constraint.fallbackSlots), attempts, now, id);
      } else {
        db.prepare(`UPDATE connector_job SET state='waiting', claim_expires=?, lease_token=NULL,
          lease_owner=NULL, delivery_started_at=NULL,
          slot_business_profile_id=COALESCE(?, slot_business_profile_id),
          slot_wait_attempts=?, slot_wait_since=COALESCE(slot_wait_since,?)
          WHERE id=?`).run(retryAt, businessProfileId ?? null, attempts, now, id);
      }
      db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, storedFailCode(code));
      db.exec('COMMIT');
      return 'waiting';
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}
export function waitConnectorJob(id: string, code: string, constraint?: JobSlotConstraint, businessProfileId?: string, now = Date.now(), attestation?: WaitAttestation) {
  return waitOrFailChargedConnectorJob(id, code, constraint, businessProfileId, now, attestation) === 'waiting';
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
        lease_token=NULL, lease_owner=NULL, delivery_started_at=NULL,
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
    AND (j.due_at IS NULL OR (j.due_at<=? AND j.due_at>=?))
    AND NOT ${CHARGED_SQL}
    ORDER BY COALESCE(j.due_at, j.created_at), j.created_at LIMIT ?`).all(now, now + RENDER_AHEAD_MS, now - OVERDUE_GRACE_MS, limit)) as Row[]).map(toJob);
}

/** Atomically claims one specific job; false when another connector won it. */
export function claimConnectorJobById(id: string, now = Date.now(), owner?: string, provenance?: RenderProvenance): ConnectorJob | undefined {
  const leaseToken = newLeaseToken();
  const row = dbWork(db => db.prepare(`UPDATE connector_job SET state='claimed',
    started_at=COALESCE(started_at,?), claim_expires=?, lease_token=?, lease_owner=?, render_machine=?, render_release=?, render_hash=?, render_brief=?,
    delivery_started_at=NULL
    WHERE id=? AND (state='queued' OR (state='claimed' AND claim_expires<=?))
    AND (due_at IS NULL OR (due_at<=? AND due_at>=?))
    AND NOT ${CHARGED_SQL}
    RETURNING *`).get(now, now + CLAIM_MS, leaseToken, safeMachineName(owner) ?? null, ...provenanceValues(owner, provenance),
      id, now, now + RENDER_AHEAD_MS, now - OVERDUE_GRACE_MS) as Row | undefined);
  return row ? { ...toJob(row), leaseToken } : undefined;
}

/**
 * Releases a claimed job back to the queue with its slot constraint cleared:
 * the claiming machine cannot serve the active account, so another machine
 * must be offered the same job instead of it parking here. A charged job is
 * never released to the queue; it fails terminally for review instead.
 */
export function releaseConnectorJob(id: string, now = Date.now(), guard?: LeaseGuard) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state, credits_charged, billing, lease_token, claim_expires
        FROM connector_job WHERE id=?`).get(id) as
        { state: string; credits_charged: number | null; billing: string | null;
          lease_token: string | null; claim_expires: number | null } | undefined;
      if (!row || row.state !== 'claimed' || !leaseMatches(row, guard, now)) {
        db.exec('ROLLBACK'); return false;
      }
      if (rowCharged(row)) { failJobRow(db, id, 'render_interrupted', now); db.exec('COMMIT'); return false; }
      db.prepare(`UPDATE connector_job SET state='queued', claim_expires=NULL,
        lease_token=NULL, lease_owner=NULL, delivery_started_at=NULL,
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

/** Queued jobs created before `before`, oldest first (brief-gone bound). */
export function listOldQueuedConnectorJobs(before: number, limit = 100): ConnectorJob[] {
  return (dbWork(db => db.prepare(select + ` WHERE j.state='queued' AND j.created_at<=?
    ORDER BY j.created_at LIMIT ?`).all(before, limit)) as Row[]).map(toJob);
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
        lease_token=NULL, lease_owner=NULL, delivery_started_at=NULL,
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
      db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)').run(id, storedFailCode(code));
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
        lease_token=NULL, lease_owner=NULL, delivery_started_at=NULL,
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

/**
 * Records the Flow account that really rendered, fallback included. The
 * final account is validated against the job's own constraint: it must be
 * the active slot, or a listed fallback while fallback was allowed; the
 * stored used_fallback is derived from that match, never trusted from the
 * caller. A report naming any other account is refused and the previous
 * record stands. Terminal jobs (done/failed) are never overwritten, so the
 * final account must be recorded before complete/fail. Legacy jobs without
 * a constraint keep recording the pool account as before.
 */
export function recordSlotUse(id: string, used: { slotId?: string | null; accountRef?: string | null; usedFallback?: boolean },
  guard?: LeaseGuard, now = Date.now()) {
  const slotId = cleanCode(used.slotId, 160);
  const accountRef = cleanAccountRef(used.accountRef);
  if (!slotId && !accountRef) return false;
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT state, slot_id, slot_account_ref, slot_allow_fallback, slot_fallbacks,
          lease_token, claim_expires
        FROM connector_job WHERE id=?`).get(id) as (SlotConstraintRow & {
          state: string; lease_token: string | null; claim_expires: number | null }) | undefined;
      if (!row || (row.state !== 'claimed' && row.state !== 'running') ||
          !leaseMatches(row, guard, now)) { db.exec('ROLLBACK'); return false; }
      const validated = validateUsedSlot(row, slotId, accountRef, used.usedFallback);
      if (!validated) { db.exec('ROLLBACK'); return false; }
      const lease = leaseSql(guard, now);
      const changed = db.prepare(`UPDATE connector_job SET used_slot_id=?, used_account_ref=?, used_fallback=?
        WHERE id=? AND state IN ('claimed','running')${lease.sql}`).run(
        validated.slotId, validated.accountRef, validated.fallback ? 1 : 0, id, ...lease.params).changes === 1;
      db.exec(changed ? 'COMMIT' : 'ROLLBACK');
      return changed;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

/**
 * Terminally fails a job nobody has claimed (queued/waiting): its brief or
 * draft is gone past the waiting bound, so no claim may hand it out again.
 */
export function failUnclaimedConnectorJob(id: string, code: string, now = Date.now()) {
  return dbWork(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT state FROM connector_job WHERE id=?').get(id) as { state: string } | undefined;
      if (!row || (row.state !== 'queued' && row.state !== 'waiting')) { db.exec('ROLLBACK'); return false; }
      failJobRow(db, id, code, now);
      db.exec('COMMIT');
      return true;
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already closed */ } throw error; }
  });
}

// The local connector reports its state (Flow windows, balances, worker) with every poll. A dashboard served from
// another machine than the connector (a VPS) cannot ask the connector directly, so it shows this last report.
export const CONNECTOR_REPORT_FRESH_MS = 90_000;
export function recordConnectorStatus(status: unknown, now = Date.now()): SanitizedConnectorReport {
  // Only the allowlisted shape is stored; the sanitized report is returned
  // so callers (TikTok adoption) also work from cleaned data, never raw.
  const clean = sanitizeConnectorReport(status);
  // Each machine (the owner's PC, a VPS) keeps its own report; the
  // dashboard shows them together. A report whose machine name does not
  // sanitise is refused explicitly (the route answers machine_name_invalid)
  // instead of landing in a shared "default" bucket another invalid
  // machine would collide with. A report with no machine field at all
  // (a connector from before machine names) keeps the legacy bucket.
  const rawMachine = status && typeof status === 'object'
    ? (status as Record<string, unknown>).machine : undefined;
  if (rawMachine !== undefined && rawMachine !== null && !clean.machine) {
    throw Object.assign(new Error('machine_name_invalid'),
      { code: 'machine_name_invalid' });
  }
  const machine = clean.machine ?? 'default';
  dbWork(db => {
    db.exec('CREATE TABLE IF NOT EXISTS connector_machine_status(machine TEXT PRIMARY KEY, payload TEXT NOT NULL, reported_at INTEGER NOT NULL)');
    db.prepare('INSERT INTO connector_machine_status(machine,payload,reported_at) VALUES(?,?,?) ON CONFLICT(machine) DO UPDATE SET payload=excluded.payload, reported_at=excluded.reported_at')
      .run(machine, JSON.stringify(clean), now);
  });
  return clean;
}
type Report = { profiles?: Record<string, unknown>[]; tiktok?: { username?: string }[]; worker?: { running?: boolean; configured?: boolean; renderer?: boolean; busy?: boolean; storyboardBlocked?: string; lastError?: string | null; handled?: number; failed?: number } } & Record<string, unknown>;
// A machine is only "siap merender" when a window's ACTIVE Flow account
// has a balance actually read recently: an unreadable/stale balance is
// not readiness, however READY the window looks.
export function flowReadyOf(report: Report, now = Date.now()): boolean {
  return (report.profiles ?? []).some(profile => {
    // A window just reopened reports OPEN/UNKNOWN while its active
    // account's balance was already read fresh (VPS restart 2026-12-18:
    // credits 50 read, chip still "Flow belum siap"). That is ready to
    // render; only a dead/signed-out window is not.
    if (['DISCONNECTED', 'NEEDS_LOGIN', 'NO_ACCOUNT_BUTTON'].includes(String(profile.status ?? ''))) return false;
    const accounts = Array.isArray(profile.accounts) ? profile.accounts as Record<string, unknown>[] : [];
    // Ready when ANY account in the window can render (fresh balance > 0):
    // the active account being the unreadable one must not paint the whole
    // machine "Flow belum siap" while the pool has ready accounts.
    // The profile-level candidate inherits the matching account's
    // problem/gate/resting (audit 2026-12-21): a fresh profile balance
    // must not paint a resting/problem account ready. restingUntil in
    // the future blocks even when the resting flag was not sent.
    const active = accounts.find(a => typeof a.account === 'string' && typeof profile.account === 'string'
      && a.account.toLowerCase() === profile.account.toLowerCase());
    const pool = [...accounts, { credits: profile.credits, creditsReadAt: profile.creditsReadAt,
      scanState: profile.scanState, problem: active?.problem, gate: active?.gate,
      resting: active?.resting, restingUntil: active?.restingUntil }];
    return pool.some(a => typeof a.credits === 'number' && Number.isFinite(a.credits) && (a.credits as number) > 0 &&
      typeof a.creditsReadAt === 'string' && Math.abs(now - Date.parse(a.creditsReadAt)) <= 20 * 60_000 &&
      (a.scanState === undefined || a.scanState === 'ready' || a.scanState === 'scanning') && !a.problem && !a.gate && !a.resting &&
      !(typeof a.restingUntil === 'number' && a.restingUntil > now));
  });
}
// Every machine's last report, fresh or stale, for per-machine status views: a dead connector must stay visible
// as dead instead of being hidden by another machine that is still reporting.
export function readConnectorMachineStatuses(now = Date.now()) {
  const rows = dbWork(db => {
    db.exec('CREATE TABLE IF NOT EXISTS connector_machine_status(machine TEXT PRIMARY KEY, payload TEXT NOT NULL, reported_at INTEGER NOT NULL)');
    return db.prepare('SELECT machine, payload, reported_at FROM connector_machine_status ORDER BY reported_at DESC').all() as { machine: string; payload: string; reported_at: number }[];
  });
  return rows.map(row => {
    let report: Report = {};
    // Sanitized on read as well: a report stored before the allowlist (or by
    // a buggy connector) never hands foreign/secret fields back out.
    try { report = sanitizeConnectorReport(JSON.parse(row.payload)) as Report; } catch { /* a damaged report shows as an empty, stale machine */ }
    return { machine: safeMachineName(row.machine) ?? 'nama-mesin-ditolak', reportedAt: row.reported_at, fresh: now - row.reported_at <= CONNECTOR_REPORT_FRESH_MS,
      profiles: report.profiles ?? [], tiktok: report.tiktok ?? [], worker: report.worker,
      version: typeof report.version === 'string' ? report.version : undefined,
      release: typeof report.release === 'number' ? report.release : undefined,
      briefVersion: typeof report.briefVersion === 'string' ? report.briefVersion : undefined, resources: normalizeConnectorResources(report.resources), update: report.update, flowReady: flowReadyOf(report) };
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
  const parse = (payload: string): Report => {
    try { return sanitizeConnectorReport(JSON.parse(payload)) as Report; } catch { return {}; }
  };
  if (!fresh.length) {
    // Stale machines stay visible as stale, with their report time: a
    // screen link or "siap" claim must never ride on an old report.
    const status = { ...(parse(rows[0].payload) as Record<string, unknown>),
      machines: rows.map(row => {
        const report = parse(row.payload);
        return { machine: row.machine, profiles: report.profiles?.length ?? 0,
          renderer: !!report.worker?.renderer, busy: !!report.worker?.busy,
          screen: report.screen === true, fresh: false, reportedAt: row.reported_at,
          version: typeof report.version === 'string' ? report.version : undefined,
          release: typeof report.release === 'number' ? report.release : undefined,
          briefVersion: typeof report.briefVersion === 'string' ? report.briefVersion : undefined,
          resources: normalizeConnectorResources(report.resources), update: report.update, autoScan: report.autoScan, uiWatch: report.uiWatch, flowReady: false, storyboardBlocked: report.worker?.storyboardBlocked, scanProgress: (report.profiles ?? []).find(profile => profile.scanProgress)?.scanProgress };
      }) };
    return { status: status as Record<string, unknown>, reportedAt: latest, fresh: false };
  }
  const reports = fresh.map(row => ({ machine: row.machine, reportedAt: row.reported_at, report: parse(row.payload) }));
  // Stale machines stay in the merged view (labelled stale): dropping them
  // whenever another machine was fresh made the VPS accounts vanish from
  // the panel and only the Desktop accounts show.
  const allReports = rows.map(row => ({ machine: row.machine, reportedAt: row.reported_at,
    fresh: now - row.reported_at <= CONNECTOR_REPORT_FRESH_MS, report: parse(row.payload) }));
  const workers = reports.map(item => item.report.worker).filter(Boolean) as NonNullable<Report['worker']>[];
  // A machine that can render (has a renderer and Flow windows) speaks for the worker state first.
  const able = reports.find(item => item.report.worker?.renderer && (item.report.profiles?.length ?? 0) > 0)?.report.worker;
  const status = {
    ok: true, online: true,
    // fresh + reportedAt per machine, so no consumer has to guess whether
    // this machine's screen/status may be trusted right now.
    machines: allReports.map(item => ({ machine: item.machine, profiles: item.report.profiles?.length ?? 0, renderer: !!item.report.worker?.renderer, busy: item.fresh && !!item.report.worker?.busy, screen: item.report.screen === true, fresh: item.fresh, reportedAt: item.reportedAt,
      version: typeof item.report.version === 'string' ? item.report.version : undefined,
      release: typeof item.report.release === 'number' ? item.report.release : undefined,
      briefVersion: typeof item.report.briefVersion === 'string' ? item.report.briefVersion : undefined, resources: normalizeConnectorResources(item.report.resources), update: item.report.update, autoScan: item.report.autoScan, uiWatch: item.report.uiWatch, flowReady: item.fresh && flowReadyOf(item.report, now), storyboardBlocked: item.fresh ? item.report.worker?.storyboardBlocked : undefined, scanProgress: (item.report.profiles ?? []).find(profile => profile.scanProgress)?.scanProgress })),
    profiles: allReports.flatMap(item => (item.report.profiles ?? []).map(profile => ({ ...profile,
      machine: item.machine, fresh: item.fresh, reportedAt: item.reportedAt,
      id: allReports.length > 1 ? `${item.machine}/${String(profile.id)}` : profile.id }))),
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

/** Manual owner retry of a skipped render: only an explicit owner action
 * calls this; automatic paths never revive 'skipped'. Due moves to now
 * (owner chose to make it anyway), error cleared. */
export function retrySkippedConnectorJob(draftId: string, now = Date.now()): boolean {
  return dbWork(db => {
    const row = db.prepare(`SELECT id FROM connector_job WHERE draft_id=? AND state='skipped'
      ORDER BY created_at DESC LIMIT 1`).get(draftId) as { id: string } | undefined;
    if (!row) return false;
    const changed = db.prepare(`UPDATE connector_job SET state='queued', due_at=?, finished_at=NULL,
      claim_expires=NULL, lease_token=NULL, lease_owner=NULL WHERE id=? AND state='skipped'`)
      .run(now, row.id).changes === 1;
    if (changed) db.prepare('DELETE FROM connector_job_error WHERE id=?').run(row.id);
    return changed;
  });
}
