import { failCode } from './fail-code';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureScheduledConnectorJob, jobCreditsCharged, listConnectorJobsForDrafts, regenerateHeldConnectorJob } from './connector-jobs';
import { reschedulePost, skipOverdueDirectJobs, sweepExpiredBrowserPosts, unpostedDraftIds } from './tiktok-direct-queue';
import { isOverdue } from './overdue-skip';
import { skipOverdueConnectorJobs } from './connector-jobs';
import { nextRecommendedSlot } from './domain';
import type { z } from 'zod';
import { parseWorkspacePayload, workspaceSchema, type WorkspaceData, type productionProfile } from './workspace-data';
import { activeTikTokAccountId, tiktokAccountIds } from './tiktok';
import { browserAccount, browserUsername, isBrowserAccount } from './browser-tiktok';
import { activeProfileId, profilesOf } from './profiles';
import { activeTikTokSlotAccount, resolveTikTokDeliverTarget } from './account-slots';
import { shopIdFrom } from './catalog';
import { productShopId } from './shop-link';
import { reviveSkippedStoryboardScenes, skipOverdueStoryboardScenes, storyboardGateForDraft, storyboardRemakePending } from './storyboard-store';
import { azkaLaneEnabled } from './render-lanes/azka';

type Profile = z.infer<typeof productionProfile>;

export { recommendedTimes } from './domain';


// Reads the stored workspace (one encrypted row) without going through the browser.
function readWorkspace(): WorkspaceData | undefined {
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
    return parseWorkspacePayload(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')));
  } catch { return undefined; }
  finally { db.close(); }
}

// Every brief that has a posting time and an enabled production profile is put in the render queue by itself,
// once per draft, so the user never has to press "produce" for each video. Idempotent: a draft that already has a
// live job is left alone.
// Failure codes raised before Flow is asked to generate anything, so no credit was spent.
export const BEFORE_SPEND = new Set(['no_profile', 'flow_not_ready', 'insufficient_credits', 'pilot_not_configured', 'profile_port_missing',
  'brief_missing', 'brief_invalid', 'prompt_missing', 'invalid_duration', 'too_many_scenes', 'render_not_configured', 'draft_not_scheduled', 'server_not_configured', 'stale_claim',
  'flow_unreachable', 'flow_ui_changed', 'flow_usage_limit',
  // The window/machine never got as far as generating: Chrome missing or
  // not started, the resource guard held the machine, or the disk was
  // full before the render began (2026-12-18: these collapsed into the
  // generic render_failed and waited for the owner forever).
  'chrome_not_found', 'chrome_not_started', 'chrome_unreachable', 'cdp_unreachable', 'resource_held', 'disk_free_low',
  'no_active_flow_slot', 'active_flow_slot_unconnected', 'active_flow_slot_insufficient', 'active_flow_slot_not_ready', 'flow_balance_wait']);
// A connector from before flow_unreachable reported the pilot's raw error. Each render starts its own pilot, which
// attaches to Chrome on its first call (the balance check, before anything is generated), so an attach timeout
// means nothing was spent either.
export { failCode };
export const spentNothing = (code: string | null | undefined) => BEFORE_SPEND.has(failCode(code));
type JobLite = { draftId: string; state: string; error: string | null; creditsCharged?: number | null; billing?: unknown; createdAt: number };
// Drafts whose latest job failed after credits were (or may have been) spent.
export function spentFailures(jobs: JobLite[]) {
  const latest = new Map<string, JobLite>();
  for (const job of jobs) { const seen = latest.get(job.draftId); if (!seen || job.createdAt > seen.createdAt) latest.set(job.draftId, job); }
  // The charge may sit in the billing JSON instead of the column; both count.
  return [...latest.values()].filter(job => job.state === 'failed' && (jobCreditsCharged(job) > 0 || !spentNothing(job.error))).map(job => job.draftId);
}
// A failure whose billing explicitly attests Flow charged 0 (total 0 and no
// scene charged) spent nothing, whatever its code: the generic render_failed
// of a scene Flow refused (charged 0) must not wait for the owner
// (2026-12-18 Mukena: render_failed, no charge recorded, production stuck
// on "tekan Coba lagi" while the owner asked the system to work by itself).
export function attestedZeroCharge(job: JobLite): boolean {
  if (jobCreditsCharged(job) > 0) return false;
  const billing = job.billing;
  if (!billing || typeof billing !== 'object' || Array.isArray(billing)) return false;
  const value = billing as { charged?: unknown; scenes?: unknown };
  if (value.charged !== 0) return false;
  if (value.scenes === undefined) return true;
  return Array.isArray(value.scenes) && value.scenes.every(scene =>
    !!scene && typeof scene === 'object' && (scene as { charged?: unknown }).charged === 0);
}
// Transient Flow failures the system retries by itself, bounded: the same
// 3-attempt budget as storyboard QC regeneration. A charge actually
// recorded (>0) still waits for the owner, so a paid render is never
// silently paid for twice; after the budget the owner is escalated to.
export const AUTO_RETRY_CODES = new Set(['render_failed', 'flow_render_failed', 'flow_queue_failed',
  'flow_result_mismatch', 'flow_file_missing', 'flow_file_empty', 'flow_render_timeout', 'flow_page_changed']);
export const AUTO_RETRY_ATTEMPTS = 3;
export function autoRetryableFailures(jobs: JobLite[]): string[] {
  const byDraft = new Map<string, JobLite[]>();
  for (const job of jobs) byDraft.set(job.draftId, [...(byDraft.get(job.draftId) ?? []), job]);
  const out: string[] = [];
  for (const [draftId, own] of byDraft) {
    const sorted = [...own].sort((a, b) => b.createdAt - a.createdAt);
    const latest = sorted[0];
    if (!latest || latest.state !== 'failed') continue;
    if (jobCreditsCharged(latest) > 0) continue;
    // Attested-zero is not an infinite pass: a policy refusal charged 0
    // would otherwise loop every backoff forever. It shares the same
    // bounded budget, and before-spend failures (no account, UI changed)
    // do not eat the transient budget.
    const retryable = attestedZeroCharge(latest) || AUTO_RETRY_CODES.has(failCode(latest.error));
    if (!retryable) continue;
    let consecutive = 0;
    for (const job of sorted) {
      if (job.state !== 'failed') break;
      if (spentNothing(job.error) && !attestedZeroCharge(job)) continue;
      if (attestedZeroCharge(job) || AUTO_RETRY_CODES.has(failCode(job.error))) consecutive++;
      else break;
    }
    if (consecutive < AUTO_RETRY_ATTEMPTS) out.push(draftId);
  }
  return out;
}
/** Drafts whose failed render truly waits for the owner (not auto-retried). */
export function ownerWaitFailures(jobs: JobLite[]): string[] {
  const auto = new Set(autoRetryableFailures(jobs));
  return spentFailures(jobs).filter(draftId => !auto.has(draftId));
}

// A failure that spent nothing is tried again by itself, but not every 5 seconds: after the second failure in a row
// the wait doubles (30 s, 1 min, 2 min, … at most 5 min), so a fault that keeps coming back (Flow changed its page,
// a window stays signed out) does not hammer Flow. flow_ui_changed waits from the first failure, since an immediate
// retry would meet the same page.
const RETRY_CAP_MS = 5 * 60_000;
export function retryAt(jobs: (JobLite & { finishedAt?: number | null })[], draftId: string) {
  const own = jobs.filter(job => job.draftId === draftId).sort((a, b) => b.createdAt - a.createdAt);
  let failures = 0;
  while (failures < own.length && own[failures].state === 'failed') failures++;
  if (!failures) return 0;
  const last = own[0];
  const slow = failCode(last.error) === 'flow_ui_changed';
  // An auto-retried Flow failure waits a minute before the next attempt:
  // retrying the same page instantly only fails the same way again.
  const auto = AUTO_RETRY_CODES.has(failCode(last.error));
  const wait = slow ? 2 * 60_000 * 2 ** (failures - 1)
    : auto ? 60_000 * 2 ** (failures - 1)
    : failures >= 2 ? 30_000 * 2 ** (failures - 2) : 0;
  return wait ? (last.finishedAt ?? last.createdAt) + Math.min(RETRY_CAP_MS, wait) : 0;
}

// The scheduler's last pass, so the dashboard can tell "nothing to do" from "it is not running". Kept on globalThis:
// instrumentation and the route handlers are bundled separately and would otherwise each see their own copy.
const holder = globalThis as typeof globalThis & { __asikoScheduler?: { lastRun: number | null; error: string | null } };
export const schedulerState = holder.__asikoScheduler ??= { lastRun: null, error: null };

/**
 * The TikTok account a draft is produced for: its business profile's
 * ACTIVE TikTok slot when one is stored (the account deliver will post
 * to), else the account the draft was made for. New drafts therefore
 * follow the slot, not a stale draft/global account.
 */
export function draftTikTokAccountId(
  data: { accountSlots?: Parameters<typeof activeTikTokSlotAccount>[0];
    accountSlotTombstones?: readonly string[];
    profiles?: { id: string }[]; [key: string]: unknown },
  draft: { profileId?: string; tiktokAccountId?: string },
  globalAccountRef: string | undefined = activeTikTokAccountId(),
): string | undefined {
  // The same resolution deliver uses, global account included: a revoked
  // or held slot/target resolves to no account at all, never to the
  // draft's stale account, so the scheduler cannot burn a render deliver
  // would refuse to post.
  const target = resolveTikTokDeliverTarget({
    accountSlots: data.accountSlots,
    accountSlotTombstones: data.accountSlotTombstones,
    businessProfileId: draft.profileId ?? 'main',
    businessProfileIds: (data.profiles ?? []).map(profile => profile.id),
    draftAccountRef: draft.tiktokAccountId,
    globalAccountRef,
  });
  return target.ok ? target.accountRef : undefined;
}

export function autoEnqueueScheduledDrafts(now = Date.now()) {
  schedulerState.lastRun = now;
  // Lane azka (mulai dari nol, keputusan Cak 2026-12-25): storyboard Flow
  // tidak digambar/QC lagi. Gate storyboard punya efek samping (membuat
  // scene + retry QC), jadi saat azka aktif gate tidak dipanggil sama
  // sekali — bukan hanya hasilnya diabaikan. QC produk hasil render
  // (deliver) tetap jalan.
  const azka = azkaLaneEnabled();
  try { skipOverdueDirectJobs(now); skipOverdueConnectorJobs(now); skipOverdueStoryboardScenes(now); } catch { /* claim guards still refuse overdue */ }
  const data = readWorkspace();
  if (!data) { schedulerState.error = 'workspace_unreadable'; return { created: 0 }; }
  schedulerState.error = null;
  const jobs = listConnectorJobsForDrafts(data.drafts.map(draft => draft.id));
  const queued = new Set(jobs.filter(job => !['failed','skipped'].includes(job.state)).map(job => job.draftId));
  // A video whose render failed AFTER Flow charged credits is not tried again by itself: every retry would cost the
  // same credits again. It waits for "Coba lagi" in the dashboard. Failures before anything was spent (no account
  // ready, not enough credits, Flow not signed in), failures attested charged 0, and transient Flow failures
  // inside their bounded auto-retry budget are retried automatically, so production runs from the existing
  // products without waiting for the owner (2026-12-18).
  for (const draftId of ownerWaitFailures(jobs)) queued.add(draftId);
  const profiles = data.productionProfiles ?? [];
  // Posting times already taken, so a moved draft never lands on top of another one.
  const taken = data.drafts.flatMap(draft => draft.scheduledAt ? [draft.scheduledAt] : []);
  let created = 0;
  for (const draft of data.drafts) {
   try {
    // Storyboard scenes must exist/move for the next slot even if the
    // posting target/profile mapping is broken; otherwise Mukena Senin
    // sat 'belum masuk antrean' with no scene rows (2026-12-21).
    if (!azka && draft.scheduledAt && !isOverdue(Date.parse(draft.scheduledAt), now)
      && Date.parse(draft.scheduledAt) <= now + 48 * 3600_000) {
      try { storyboardGateForDraft(draft.id); } catch { /* reason surfaces in queue */ }
    }
    // A revoked TikTok slot/target: no render is queued at all. Deliver
    // would refuse the finished video, so rendering it only burns credits.
    const target = resolveTikTokDeliverTarget({
      accountSlots: data.accountSlots,
      accountSlotTombstones: data.accountSlotTombstones,
      businessProfileId: draft.profileId ?? 'main',
      businessProfileIds: (data.profiles ?? []).map(profile => profile.id),
      draftAccountRef: draft.tiktokAccountId,
      // The global account is part of the target: a draft without its own
      // account whose global account was revoked (or whose profile slot
      // is held) must not burn a render deliver would refuse.
      globalAccountRef: activeTikTokAccountId(),
    });
    if (!target.ok) continue;
    // No posting account at all (no slot, no draft account, no global):
    // rendering now only burns credits for a video with nowhere to post.
    if (!target.accountRef) continue;
    // Production settings follow the resolved posting account only. The
    // draft's old account settings are never a fallback for duration/
    // resolution when the slot account has none: rendering at the old
    // account's quality for the slot account would spend against a
    // profile the user stopped choosing. No settings for the target
    // account means no render is queued until they exist.
    const accountId = draftTikTokAccountId(data, draft);
    const profile = accountId
      ? profiles.find(item => item.accountId === accountId && item.enabled)
      : undefined;
    if (!profile) continue;
    if (!draft.scheduledAt) continue;
    // SKIP OVERDUE (2026-12-20 19.30): slot terlewat dilewati, tidak
    // digeser/dibuat ulang otomatis. Hanya retry manual owner; slot
    // berikutnya diisi konten baru brief terkunci oleh Autopilot.
    if (isOverdue(Date.parse(draft.scheduledAt), now)) continue;
    // Final-video QC proved a mismatch/glitch and held the post: the
    // system regenerates it by itself with the QC reason as repair note,
    // bounded to 2 automatic regenerations, instead of waiting for the
    // owner. An UNVERIFIED hold (QC unavailable) never burns a re-render.
    const heldDetail = heldQcDetail(draft.id);
    if (heldDetail && !/belum terverifikasi/i.test(heldDetail)
      && jobs.filter(job => job.draftId === draft.id && job.repairNote).length < 2
      && (azka || storyboardGateForDraft(draft.id).ok)) {
      let due = Date.parse(draft.scheduledAt);
      if (due <= now) {
        const next = nextRecommendedSlot(now, profile.recommendedTimes, taken);
        if (!rescheduleDraft(draft.id, next)) continue;
        taken.push(next); draft.scheduledAt = next; due = Date.parse(next);
      }
      if (regenerateHeldConnectorJob(draft.id, Number(profile.duration), profile.resolution, due, now)) {
        created++; queued.add(draft.id); continue;
      }
    }
    // Storyboard must move even when a render job already exists: the
    // gate ensures scenes + auto-retries QC. Skipping it for queued
    // drafts stranded 4 Mukena with no scenes/QC progress (2026-12-20).
    if (!azka && Date.parse(draft.scheduledAt) <= now + 48 * 3600_000) storyboardGateForDraft(draft.id);
    if (queued.has(draft.id)) continue;
    // Storyboard gate: scene stills + thumbnail are drawn in Flow (0 image
    // credits) and QC'd against the real product photo BEFORE any video
    // credit is spent. Until the gate passes the render is not queued.
    if (!azka && !storyboardGateForDraft(draft.id).ok) continue;
    if (retryAt(jobs, draft.id) > now) continue;
    // Due inside grace: render for this slot now; overdue was skipped above.
    ensureScheduledConnectorJob(draft.id, Number(profile.duration), profile.resolution, [], Date.parse(draft.scheduledAt));
    created++;
   } catch { /* one broken draft must not starve every later slot */ }
  }
  return { created };
}

// Where every upcoming video stands, so the dashboard can say why one has not been made yet.
export type QueueState = 'queued' | 'rendering' | 'ready' | 'posting' | 'posted' | 'post_failed' | 'failed' | 'not_queued' | 'skipped';
// The posting state of each draft's newest finished video (table of lib/tiktok-direct-queue), read directly so this
// module does not import the queue (which imports this one).
// Drafts whose finished video is held by its visual check (Review kuliner): they stay on the list until the owner
// approves them, however long ago their time was.
/** QC reason of a draft's held finished video, if any. */
export function heldQcDetail(draftId: string): string | null {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) return null;
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare(`SELECT e.log_id FROM direct_job j JOIN direct_job_error e ON e.id=j.id
      WHERE j.draft_id=? AND j.state='review' AND e.code='qc_failed' AND j.media IS NOT NULL
      ORDER BY j.due DESC LIMIT 1`).get(draftId) as { log_id: string | null } | undefined;
    return row?.log_id ?? null;
  } catch { return null; } finally { db.close(); }
}
export function heldDraftIds() {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) return new Set<string>();
  const db = new DatabaseSync(path);
  try {
    return new Set((db.prepare(`SELECT j.draft_id FROM direct_job j JOIN direct_job_error e ON e.id=j.id WHERE j.state='review' AND e.code='qc_failed'
      AND j.draft_id IS NOT NULL`).all() as { draft_id: string }[]).map(row => row.draft_id));
  } catch { return new Set<string>(); } finally { db.close(); }
}
/** The stored post-error detail the owner may read in the panel. The
 * connector's UI snapshot ("tahap product_search: … tampilan terlihat —
 * tombol: …; kolom: …") was stored in direct_job_error but filtered out
 * here, so the red panel never showed what TikTok actually displayed
 * (live 2026-12-25) and every fix guessed. Only the bounded safe shapes
 * pass — step name, caption counts, or the visible-words snapshot —
 * re-masked (e-mail/long digit runs) and capped; free text never does. */
export function safePostDetail(code: string | null, logId: string | null): string | null {
  if (!logId) return null;
  if (code === 'qc_failed' || code === 'caption_not_set') return logId;
  if (/^tahap [a-z0-9_]{1,40}$/.test(logId)) return logId;
  if (/^tahap [a-z0-9_]{1,40}: [^\n]{0,560}tampilan terlihat — [^\n]{0,560}$/.test(logId))
    return logId.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
      .replace(/\d{9,}/g, '[angka]').slice(0, 640);
  if (/^tahap caption: caption terbaca \d+ dari \d+ (?:huruf|karakter)$/.test(logId))
    return logId.slice(0, 120);
  return null;
}
function postStates(draftIds: string[]) {
  const states = new Map<string, { state: string; hasMedia?: boolean; error: string | null; detail: string | null; due: number; aiLabelAt?: number | null; contentCheckAt?: number | null; coverAt?: number | null; handedAt?: number | null;
    attempts?: number | null; scheduleAttempts?: number | null; verifyAttempts?: number | null; nextCheck?: number | null;
    leaseStartedAt?: number | null; url?: string | null; proofAt?: number | null; productAt?: number | null; captionAt?: number | null; accountAt?: number | null; expectedUsername?: string | null }>();
  const path = process.env.ASKO_DB_PATH;
  if (!draftIds.length || !path || !isAbsolute(path)) return states;
  const db = new DatabaseSync(path);
  try {
    const cols = new Set((db.prepare('PRAGMA table_info(direct_job)').all() as { name: string }[]).map(item => item.name));
    const proof = cols.has('ai_label_at') ? `, j.ai_label_at, j.content_check_at, ${cols.has('cover_at') ? 'j.cover_at' : 'NULL AS cover_at'}, j.handed_at` : ', NULL AS ai_label_at, NULL AS content_check_at, NULL AS cover_at, NULL AS handed_at';
    const retryCols = cols.has('verify_attempts')
      ? ', j.attempts, j.schedule_attempts, j.verify_attempts, j.next_check'
      : ', NULL AS attempts, NULL AS schedule_attempts, NULL AS verify_attempts, NULL AS next_check';
    const leaseCol = cols.has('lease_started_at') ? ', j.lease_started_at' : ', NULL AS lease_started_at';
    const linkCols = cols.has('tiktok_url') ? ', j.tiktok_url, j.proof_at, j.product_at, j.caption_at, j.account_at, j.expected_username'
      : ', NULL AS tiktok_url, NULL AS proof_at, NULL AS product_at, NULL AS caption_at, NULL AS account_at, NULL AS expected_username';
    // A superseded post (QC regenerate: media cleared, error
    // qc_regenerated, attempts 0) can never post again and must never
    // drive the dashboard: with the same due as its replacement it won
    // the map below by row order and Sepatu sat at "percobaan 0 dari 3"
    // for half an hour while the real post's state stayed hidden
    // (2026-12-19). Only rows that can still post count.
    const rows = db.prepare(`SELECT j.draft_id, j.state, j.due, j.media IS NOT NULL AS has_media, e.code, e.log_id${proof}${retryCols}${leaseCol}${linkCols} FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id
      WHERE j.draft_id IN (${draftIds.map(() => '?').join(',')}) AND j.state<>'superseded' ORDER BY j.due`).all(...draftIds) as { draft_id: string; state: string; due: number; has_media: number; code: string | null; log_id: string | null; ai_label_at: number | null; content_check_at: number | null; cover_at: number | null; handed_at: number | null; attempts: number | null; schedule_attempts: number | null; verify_attempts: number | null; next_check: number | null; lease_started_at: number | null; tiktok_url: string | null; proof_at: number | null; product_at: number | null; caption_at: number | null; account_at: number | null; expected_username: string | null }[];
    for (const row of rows) states.set(row.draft_id, { state: row.state, hasMedia: !!row.has_media, error: row.code,
      // The failing step and the safe UI snapshot must be visible, or
      // every fix guesses (2026-12-18 schedule step; 2026-12-25 product
      // panel snapshot stored but never shown in the red panel).
      detail: safePostDetail(row.code, row.log_id), due: Number(row.due),
      aiLabelAt: row.ai_label_at ?? null, contentCheckAt: row.content_check_at ?? null, coverAt: row.cover_at ?? null, handedAt: row.handed_at ?? null,
      attempts: row.attempts ?? null, scheduleAttempts: row.schedule_attempts ?? null,
      verifyAttempts: row.verify_attempts ?? null, nextCheck: row.next_check ?? null,
      leaseStartedAt: row.lease_started_at ?? null, url: row.tiktok_url ?? null, proofAt: row.proof_at ?? null,
      productAt: row.product_at ?? null, captionAt: row.caption_at ?? null, accountAt: row.account_at ?? null,
      expectedUsername: row.expected_username ?? null });
  } catch { /* no video posted yet */ } finally { db.close(); }
  return states;
}
// `detail`: what the quality check found in a video it held (reason qc_failed), e.g. "Shot 3: jaket jadi biru".
// `profileId`: the business profile the video belongs to; the dashboard only shows the open profile's videos.
// `suggest`: for a finished video that missed its time, the next free posting times of its profile (Asiko's advice
// for "Jadwalkan ulang").
export type RenderProvenanceView = { renderedAt?: number | null; machine?: string | null; release?: number | null; hash?: string | null; briefVersion?: string | null };
export type QueueItem = { draftId: string; scheduledAt: string; state: QueueState; reason: string | null; retry?: boolean; detail?: string; title?: string; profileId?: string; profileName?: string; account?: string; accountRef?: string; suggest?: string[]; render?: RenderProvenanceView; proof?: { aiLabelAt?: number | null; contentCheckAt?: number | null; coverAt?: number | null; handedAt?: number | null; url?: string | null; proofAt?: number | null; productAt?: number | null; captionAt?: number | null; accountAt?: number | null; account?: string | null };
  // Auto-retry state (2026-12-19): the system retries posting/scheduling
  // by itself; the dashboard shows the attempt, budget, and next try
  // instead of asking the owner to press a button. `owner` is true only
  // when escalation is real: QC hold, or an uncertain outcome whose
  // TikTok verification budget is exhausted.
  autoRetry?: { kind: 'post' | 'schedule' | 'verify'; attempt: number; budget: number; nextAt?: number | null; owner?: boolean;
    // Why it has not moved yet, so "percobaan 0" is never a mystery:
    // backoff (next try at nextAt), due (posts at its airtime nextAt),
    // connector (due and backoff both passed; waiting for a connector
    // to claim it since sinceAt).
    waiting?: 'backoff' | 'due' | 'connector'; sinceAt?: number | null };
  // Honest posting state: when the claim started and when its lease ends
  // (after which TikTok is verified before any repost), so a long
  // "Sedang diposting" always says how long and what happens next.
  postingSince?: number | null; postingLeaseUntil?: number | null };
// The next `count` free posting times of a profile after `now` (times already taken by other videos are skipped).
export function suggestSlots(now: number, times: string[], taken: string[], count = 3) {
  const out: string[] = [];
  const used = [...taken];
  for (let i = 0; i < count; i++) { const next = nextRecommendedSlot(now, times, used); out.push(next); used.push(next); }
  return out;
}
// Moves a finished video that missed its time to `at` (a future time): the draft and its post together.
export function rescheduleMissedPost(draftId: string, at: string, now = Date.now(), move = reschedulePost) {
  const due = Date.parse(at);
  if (!Number.isFinite(due) || due < now + 60_000 || due > now + 60 * 86_400_000) return false;
  const iso = new Date(due).toISOString();
  if (!rescheduleDraft(draftId, iso)) return false;
  if (move(draftId, due)) return true;
  // No finished post to move (skipped at storyboard/render stage):
  // owner reschedule revives it for the new slot.
  reviveSkippedStoryboardScenes(draftId, due, now);
  return true;
}
// `profile`: only that business profile's videos (the dashboard); all of them otherwise (push, scheduler).
type Draft = z.infer<typeof workspaceSchema>['drafts'][number];
type AutoRetryView = NonNullable<QueueItem['autoRetry']>;
export function autoRetryView(kind: AutoRetryView['kind'], attempt: number, budget: number,
  post: { due: number; nextCheck?: number | null }, now: number, owner?: boolean): AutoRetryView {
  const nextCheck = post.nextCheck ?? 0;
  if (nextCheck > now) return { kind, attempt, budget, nextAt: nextCheck, waiting: 'backoff', ...(owner ? { owner } : {}) };
  if (kind === 'post' && post.due > now) return { kind, attempt, budget, nextAt: post.due, waiting: 'due', ...(owner ? { owner } : {}) };
  if (kind === 'schedule' && post.due > now && (attempt >= budget || post.due - now <= 25 * 60_000))
    return { kind, attempt, budget, nextAt: post.due, waiting: 'due', ...(owner ? { owner } : {}) };
  return { kind, attempt, budget, nextAt: null, waiting: 'connector',
    sinceAt: Math.max(post.due, nextCheck), ...(owner ? { owner } : {}) };
}
export function productionQueue(now = Date.now(), profile?: string): QueueItem[] {
  // Lane azka: queue view tidak memanggil gate storyboard (efek samping
  // membuat scene + retry QC) dan tidak menampilkan alasan storyboard_*.
  const azka = azkaLaneEnabled();
  // Dashboard reads also expire orphaned post leases, so "Sedang
  // diposting" can never outlive its lease cap on screen (2026-12-19).
  try { sweepExpiredBrowserPosts(now); skipOverdueDirectJobs(now); skipOverdueConnectorJobs(now); skipOverdueStoryboardScenes(now); } catch { /* scheduler tick retries */ }
  const data = readWorkspace();
  if (!data) return [];
  const jobs = listConnectorJobsForDrafts(data.drafts.map(draft => draft.id));
  const profiles = data.productionProfiles ?? [];
  const connected = tiktokAccountIds();
  const held = heldDraftIds();
  // A finished video that was never posted stays listed however old it is: its credits were spent.
  const unposted = unpostedDraftIds(now);
  const upcoming = data.drafts.filter(draft => (!profile || (draft.profileId ?? 'main') === profile) && draft.scheduledAt && (Date.parse(draft.scheduledAt) > now - 7 * 24 * 3600_000))
    .sort((a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!));
  const posts = postStates(upcoming.map(draft => draft.id));
  const taken = data.drafts.flatMap(draft => draft.scheduledAt && Date.parse(draft.scheduledAt) > now ? [draft.scheduledAt] : []);
  const timesOf = (draft: Draft) => profiles.find(item => item.accountId === draft.tiktokAccountId)?.recommendedTimes ?? profiles.find(item => item.enabled)?.recommendedTimes ?? ['19:00'];
  const items = upcoming.map(draft => withSuggestions(draft, itemOf(draft)));
  // Next slot first: terminal skipped overdue never heads the panel.
  const sorted = items.sort((a, b) => Number(a.state === 'skipped') - Number(b.state === 'skipped') || Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  return [...sorted.filter(i => i.state !== 'skipped').slice(0, 30), ...sorted.filter(i => i.state === 'skipped').slice(-10)];
  function withSuggestions(draft: Draft, item: QueueItem): QueueItem {
    // Reschedule suggestions only where the owner really decides (QC
    // hold, uncertain outcome past its verify budget). Everything else
    // retries automatically and must not look like owner homework.
    const missed = item.state === 'post_failed' && !!item.autoRetry?.owner;
    if (!missed) return item;
    // Each missed video is offered a different first time.
    const suggest = suggestSlots(now, timesOf(draft), taken);
    taken.push(suggest[0]);
    return { ...item, suggest };
  }
  function itemOf(draft: Draft): QueueItem {
      const own = jobs.filter(job => job.draftId === draft.id);
      const live = own.find(job => job.state !== 'failed');
      const business = profilesOf(data as never).find(item => item.id === (draft.profileId ?? 'main'));
      const accountId = draft.tiktokAccountId ?? draftTikTokAccountId(data as never, draft) ?? business?.tiktokAccountId;
      const renderJob = live?.state === 'done' ? live : own.find(job => job.state === 'done');
      const base = { draftId: draft.id, scheduledAt: draft.scheduledAt!, title: draft.brief.title, profileId: draft.profileId ?? 'main',
        ...(renderJob ? { render: { renderedAt: renderJob.finishedAt, machine: renderJob.renderMachine ?? null,
          release: renderJob.renderRelease ?? null, hash: renderJob.renderHash ?? null, briefVersion: renderJob.renderBrief ?? null } } : {}),
        profileName: business?.name, account: accountId && isBrowserAccount(accountId) ? '@' + browserUsername(accountId) : undefined, accountRef: accountId };
      const post = posts.get(draft.id);
      // Draft-level terminal skip: a storyboard-stage draft may have no
      // render/post job at all, so job sweeps alone left it 'menunggu
      // storyboard/QC' forever (Gamis Minggu, 2026-12-21). Posted/native/
      // proof/uncertain keep their anti-double paths below.
      const uncertain = post && ['proof_pending','verifying','posting','sending','processing','TIKTOK_SCHEDULED','PUBLISH_COMPLETE'].includes(post.state);
      if (isOverdue(Date.parse(draft.scheduledAt!), now) && !uncertain
        && !(post?.state === 'review' && post.error && post.error !== 'qc_failed'))
        return { ...base, state: 'skipped', reason: 'skipped_overdue', retry: true } as QueueItem;
      if (post?.state === 'skipped') return { ...base, state: 'skipped', reason: post.error ?? 'skipped_overdue', retry: true,
        ...(post.detail ? { detail: post.detail } : {}) } as QueueItem;
      if (live?.state === 'skipped') return { ...base, state: 'skipped', reason: live.error ?? 'skipped_overdue', retry: true } as QueueItem;
      if (post && (post.aiLabelAt || post.contentCheckAt || post.coverAt || post.handedAt || post.url || post.proofAt)) (base as QueueItem).proof = { aiLabelAt: post.aiLabelAt ?? null, contentCheckAt: post.contentCheckAt ?? null, coverAt: post.coverAt ?? null, handedAt: post.handedAt ?? null, url: post.url ?? null, proofAt: post.proofAt ?? null, productAt: post.productAt ?? null, captionAt: post.captionAt ?? null, accountAt: post.accountAt ?? null, account: post.expectedUsername ? '@' + post.expectedUsername : null };
      // A storyboard being remade after the render finished (QC regenerate)
      // means the video is NOT ready, however the old job/post rows look
      // (audit 2026-12-18: Tas Tote "Video siap" vs scenes not drawn).
      if (!azka && live?.state === 'done' && storyboardRemakePending(draft.id, live.finishedAt ?? 0)) {
        const gate = storyboardGateForDraft(draft.id);
        return { ...base, state: 'queued', reason: !gate.ok ? gate.code : 'storyboard_qc', ...(!gate.ok ? { detail: gate.detail } : {}) } as QueueItem;
      }
      if (post && (live?.state === 'done' || post.hasMedia || post.state === 'TIKTOK_SCHEDULED' || post.state === 'PUBLISH_COMPLETE' || post.state === 'proof_pending')) {
        if (post.state === 'PUBLISH_COMPLETE' && post.proofAt && post.url) return { ...base, state: 'posted', reason: null } as QueueItem;
        if (post.state === 'PUBLISH_COMPLETE' || post.state === 'proof_pending') return { ...base, state: 'posting', reason: 'proof_pending',
          autoRetry: autoRetryView('verify', post.verifyAttempts ?? 0, 6, post, now) } as QueueItem;
        // Handed to TikTok's own scheduler: TikTok publishes it at that time (shown as posted once the time has passed).
        if (post.state === 'TIKTOK_SCHEDULED') return { ...base, scheduledAt: new Date(post.due).toISOString(), ...(post.due > now ? { state: 'ready', reason: 'tiktok_scheduled' } : { state: 'posting', reason: 'proof_pending', autoRetry: autoRetryView('verify', post.verifyAttempts ?? 0, 6, post, now) }) } as QueueItem;
        if (post.state === 'verifying') return { ...base, state: 'posting', reason: 'verifying_tiktok',
          autoRetry: autoRetryView('verify', post.verifyAttempts ?? 1, 6, post, now) } as QueueItem;
        if (post.state === 'posting' || post.state === 'sending' || post.state === 'processing')
          return { ...base, state: 'posting', reason: null,
            postingSince: post.leaseStartedAt ?? null, postingLeaseUntil: post.nextCheck ?? null } as QueueItem;
        if (post.state === 'review' || post.state === 'FAILED') {
          const reason = post.error ?? 'publication_uncertain';
          const owner = reason === 'qc_failed' || (post.verifyAttempts ?? 0) >= 6;
          return { ...base, state: 'post_failed', reason, ...(post.detail ? { detail: post.detail } : {}),
            autoRetry: autoRetryView('verify', post.verifyAttempts ?? 0, 6, post, now, owner) } as QueueItem;
        }
        if (post.state === 'scheduled' && !post.error) return { ...base, state: 'ready', reason: null,
          autoRetry: autoRetryView('post', post.attempts ?? 0, 3, post, now) } as QueueItem;
        if (post.error) return { ...base, state: 'ready', reason: post.error, ...(post.detail ? { detail: post.detail } : {}),
          autoRetry: post.error === 'schedule_retry' || post.error === 'schedule_unavailable' || (post.error ?? '').startsWith('ui_changed_schedule')
            ? autoRetryView('schedule', post.scheduleAttempts ?? 0, 8, post, now)
            : autoRetryView('post', post.attempts ?? 0, 3, post, now) } as QueueItem;
      }
      if (live) {
        // A queued render still locked by the storyboard gate must say so,
        // not look like an ordinary queue while the chip claims PC ready.
        const gate = !azka && (live.state === 'queued' || live.state === 'waiting') ? storyboardGateForDraft(draft.id) : { ok: true as const };
        return { ...base, state: live.state === 'done' ? 'ready' : live.state === 'queued' || live.state === 'waiting' ? 'queued' : 'rendering',
          reason: !gate.ok ? gate.code : live.state === 'waiting' ? live.error : null,
          ...(!gate.ok ? { detail: gate.detail } : {}) } as QueueItem;
      }
      if (own[0]) return { ...base, state: 'failed', reason: own[0].error ? failCode(own[0].error) : 'failed', retry: ownerWaitFailures(own).length > 0 } as QueueItem;
      const profile = draft.tiktokAccountId ? profiles.find(item => item.accountId === draft.tiktokAccountId) : profiles.find(item => item.enabled);
      // A draft made for a TikTok account that is no longer connected (reconnected with another app, removed)
      // never matches the current account's production settings.
      const gone = !!draft.tiktokAccountId && !connected.includes(draft.tiktokAccountId);
      const gate = azka ? { ok: true as const } : storyboardGateForDraft(draft.id);
      const reason = gone ? 'tiktok_disconnected' : !draft.tiktokAccountId && !profile ? 'no_tiktok' : !profile ? 'no_production' : !profile.enabled ? 'production_off'
        : !gate.ok ? gate.code : 'waiting_scheduler';
      return { ...base, state: 'not_queued', reason, ...(!gate.ok && reason === gate.code ? { detail: gate.detail } : {}) } as QueueItem;
  }
}

// Facts about the stored workspace for the production health check (lib/production-health): how many drafts it
// holds, which TikTok Shop creators post its yellow-cart videos, and the videos of the next two days whose product
// has no TikTok Shop ID (their cart may not be attached).
export function workspaceFacts(now = Date.now(), profileId?: string) {
  const data = readWorkspace();
  if (!data) return undefined;
  const profiles = data.productionProfiles ?? [];
  const shopCreators = [...new Set(profiles.filter(item => item.enabled && item.shopAnchor && item.shopCreatorId).map(item => item.shopCreatorId!))];
  const soon = data.drafts.filter(draft => {
    if (!draft.scheduledAt || profileId && (draft.profileId ?? 'main') !== profileId) return false;
    const at = Date.parse(draft.scheduledAt);
    if (at <= now || at > now + 48 * 3600_000) return false;
    const profile = profiles.find(item => item.accountId === draft.tiktokAccountId);
    return !!profile?.enabled && !!profile.shopAnchor;
  });
  // A product with neither an ID nor a link that holds one (a share link is looked up when it is posted).
  // Named once per product (not once per video), as Produk is where it is fixed.
  const business = profilesOf(data as never);
  const scope = (draft: Draft) => { const profile = business.find(item => item.id === (draft.profileId ?? 'main'));
    const accountId = draftTikTokAccountId(data as never, draft) ?? profile?.tiktokAccountId;
    return { profileId: draft.profileId ?? 'main', profileName: profile?.name,
      account: accountId && isBrowserAccount(accountId) ? '@' + browserUsername(accountId) : undefined }; };
  const seenCart = new Set<string>();
  const cartGaps = soon.flatMap(draft => { const product = liveProduct(data, draft);
    if (!product || shopIdFrom(product.shopId) || shopIdFrom(product.target ?? '')) return [];
    const item = { title: product.name, ...scope(draft) }; const key = item.profileId + ':' + item.title;
    if (seenCart.has(key)) return []; seenCart.add(key); return [item]; });
  const cartless = soon.filter(draft => !draft.product).map(draft => ({ title: draft.brief.title, ...scope(draft) }));
  const businessProfiles = business.map(profile => ({ id: profile.id, name: profile.name,
    account: profile.tiktokAccountId && isBrowserAccount(profile.tiktokAccountId) ? '@' + browserUsername(profile.tiktokAccountId) : undefined }));
  const shopProfiles = profiles.filter(item => item.enabled && item.shopAnchor && item.shopCreatorId).map(item => {
    const profile = business.find(candidate => candidate.tiktokAccountId === item.accountId);
    return { creatorId: item.shopCreatorId!, profileId: profile?.id, profileName: profile?.name,
      account: item.accountId && isBrowserAccount(item.accountId) ? '@' + browserUsername(item.accountId) : undefined };
  });
  return { draftCount: data.drafts.length, shopCreators, cartGaps, cartless, businessProfiles, shopProfiles };
}

// A draft keeps a copy of its product from the day it was written. The product as it is NOW in Produk is used for
// the yellow cart, so an ID or link filled in later counts (the copy is the fallback for a deleted product).
type ProductRef = NonNullable<z.infer<typeof workspaceSchema>['drafts'][number]['product']>;
export function liveProduct(data: { products?: ProductRef[] } | null | undefined, draft: { product?: ProductRef } | undefined): ProductRef | undefined {
  if (!draft?.product) return undefined;
  const current = (data?.products ?? []).find(item => item.id === draft.product!.id);
  return current ? { ...draft.product, ...current } : draft.product;
}

// What the posting worker needs to know about a draft: whether its profile posts it with a TikTok Shop product
// anchor, and with which creator and product. Undefined means an ordinary (private) post. `hold` means the profile
// posts with the yellow cart but the cart cannot be attached (no product ID, the creator is not connected): the
// video is held for the owner instead of going out without its cart.
export type ShopPlan = { creator: string; productId: string; productName: string } | { hold: 'cart_unavailable' | 'shop_creator_disconnected' };
export async function shoppablePlan(draftId: string, connected: string[], fetcher?: typeof fetch): Promise<ShopPlan | undefined> {
  const data = readWorkspace();
  const draft = data?.drafts.find(item => item.id === draftId);
  if (!data || !draft?.product) return undefined;
  // The production profile of the account the video will actually post
  // to (the active TikTok slot), not the account the draft was made for.
  const accountId = draftTikTokAccountId(data, draft);
  const profile = (data.productionProfiles ?? []).find(item => item.accountId === accountId);
  if (!profile?.shopAnchor) return undefined;
  if (!profile.shopCreatorId || !connected.includes(profile.shopCreatorId)) return { hold: 'shop_creator_disconnected' };
  const product = liveProduct(data, draft)!;
  const productId = await productShopId(product, fetcher);
  if (!productId) return { hold: 'cart_unavailable' };
  return { creator: profile.shopCreatorId, productId, productName: product.name };
}

// A video that finished rendering long after its posting time (PC was off, credits ran out) is not posted at
// whatever hour it happens to be ready: it moves to its profile's next posting time. Returns the new time, or
// undefined when it is still on time (or cannot be moved).
export const LATE_GRACE_MS = 30 * 60_000;
export function moveLateDraft(draftId: string, now = Date.now()) {
  // SKIP OVERDUE: a video finished after its slot is NOT moved to the
  // next slot automatically. Inside grace it posts for its own slot;
  // overdue it is enqueued with its past due and the skip sweep
  // terminals it — only manual owner retry revives it.
  void draftId; void now;
  return undefined;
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
    const data = parseWorkspacePayload(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')));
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
// What the connector needs to post a draft's video in TikTok Studio: who may watch it, and the product to tag with
// the yellow cart when the account's production profile asks for it (searched in the account's showcase by its
// TikTok Shop ID, else by name).
export async function browserPostPlan(draftId: string | null | undefined, fetcher?: typeof fetch) {
  const data = readWorkspace();
  const draft = draftId ? data?.drafts.find(item => item.id === draftId) : undefined;
  // Privacy/yellow-cart settings follow the posting account deliver
  // resolved (the business profile's active TikTok slot), so a draft made
  // for another account does not post with that account's privacy/cart.
  const accountId = data && draft ? draftTikTokAccountId(data, draft) : undefined;
  const profile = (data?.productionProfiles ?? []).find(item => item.accountId === accountId);
  // The ID is taken from the product's link (or the page its share link opens) when it was not typed in.
  const current = profile?.shopAnchor ? liveProduct(data, draft) : undefined;
  const productId = current ? await productShopId(current, fetcher) : '';
  const product = current ? { id: productId || undefined, name: current.name } : undefined;
  // Cover source photo: product tagged in yellow cart, else draft product. The post-cover route
  // composites a unique safe-zone hook over it; the raw photo is only an emergency fallback.
  const coverProductId = (current ?? liveProduct(data, draft))?.id;
  // A video scheduled by hand without a draft (Pengaturan lanjutan) is a test: only the owner sees it.
  return { privacy: !draft ? 'private' as const : profile?.browserPrivacy ?? 'public', product, title: draft?.brief.title, coverProductId,
    coverSeed: draft?.id ?? coverProductId ?? 'asiko', coverCaption: draft?.caption, caption: draft?.caption, coverGoal: draft?.brief.goal };
}

// WHERE THE OPEN PROFILE'S VIDEOS ARE POSTED, as the dashboard tells the owner. Posting goes through the TikTok
// account signed in to a connector's Chrome window (TikTok Studio); TikTok's developer API is not needed for it.
// A window account is "ready" while a connector reports it signed in (every report names the signed-in windows).
export type PostingStatus = { ready: boolean; via: 'window' | 'api' | 'none'; username?: string; text: string };
export const WINDOW_FRESH_MS = 30 * 60_000;
export function postingStatus(profileId?: string, now = Date.now()): PostingStatus | undefined {
  const data = readWorkspace();
  if (!data) return undefined;
  const id = profileId ?? activeProfileId(data);
  const profile = profilesOf(data).find(item => item.id === id);
  const latest = data.drafts.filter(draft => (draft.profileId ?? 'main') === id && draft.tiktokAccountId).sort((a, b) => Date.parse(b.scheduledAt ?? '') - Date.parse(a.scheduledAt ?? ''))[0];
  // A new draft for this profile follows its ACTIVE TikTok slot (the same
  // account deliver will post to), ahead of the profile link, the newest
  // draft's account, and the global active account.
  const heldTarget = resolveTikTokDeliverTarget({
    accountSlots: data.accountSlots,
    accountSlotTombstones: data.accountSlotTombstones,
    businessProfileId: id,
    businessProfileIds: (data.profiles ?? []).map(profile => profile.id),
    draftAccountRef: profile?.tiktokAccountId ?? latest?.tiktokAccountId,
    globalAccountRef: activeTikTokAccountId() });
  if (!heldTarget.ok) return { ready: false, via: 'none',
    text: heldTarget.code === 'tiktok_slot_revoked'
      ? 'Akun TikTok profil ini sudah dicabut, jadi posting berhenti. Aktifkan slot TikTok lain di Akun Terhubung, atau pilih kembali akun lama secara eksplisit di sana.'
      : 'Belum ada slot TikTok aktif untuk profil ini, jadi posting berhenti dan tidak dialihkan ke akun lama. Aktifkan slot TikTok di Akun Terhubung, atau pilih kembali akun lama secara eksplisit di sana.' };
  const accountId = heldTarget.accountRef;
  if (!accountId) return { ready: false, via: 'none', text: 'Belum ada akun TikTok. Buka “Lihat layar”, login TikTok di jendela Chrome connector, lalu tunggu sebentar sampai akunnya terdeteksi.' };
  if (isBrowserAccount(accountId)) {
    const username = browserUsername(accountId);
    const seen = browserAccount(accountId);
    if (!seen) return { ready: false, via: 'window', username, text: `TikTok @${username} belum terlihat login di jendela Chrome connector. Buka “Lihat layar” lalu login TikTok.` };
    if (now - seen.seenAt > WINDOW_FRESH_MS) {
      const hours = Math.round((now - seen.seenAt) / 3_600_000);
      return { ready: false, via: 'window', username, text: `TikTok @${username} terakhir terlihat di jendela Chrome connector ${hours < 1 ? 'kurang dari 1 jam' : hours + ' jam'} lalu. Pastikan connector menyala dan TikTok masih login (cek lewat “Lihat layar”).` };
    }
    return { ready: true, via: 'window', username, text: `TikTok @${username} siap: video diposting otomatis lewat jendela Chrome connector.` };
  }
  return tiktokAccountIds().includes(accountId)
    ? { ready: true, via: 'api', text: 'TikTok tersambung: video diposting otomatis pada jadwalnya.' }
    : { ready: false, via: 'api', text: 'Akun TikTok profil ini sudah tidak tersambung. Login TikTok di jendela Chrome connector lewat “Lihat layar”.' };
}
