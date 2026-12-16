import { briefForDraft, slotSourceForDraft, validBriefForClaim } from './connector-deliver';
import {
  failUnclaimedConnectorJob, failWaitingSlotJob, listOldQueuedConnectorJobs, listWaitingSlotJobs,
  releaseWaitingSlotJobs, reparkWaitingSlotJob, resumeWaitingSlotJob, sweepExpiredConnectorJobs,
} from './connector-jobs';
import { accountSlotsEnabled, queueFlowSlotConstraint, validSlotConstraint } from './account-slot-queue';

// A waiting job whose draft/workspace stays unreadable this long is failed
// terminally as draft_not_found instead of re-parking forever: a day is far
// past any transient read failure, and the owner can still press
// "Coba lagi" if the draft comes back. Insufficient-balance waits have no
// such bound (a refill may take days; their retry backs off instead).
export const DRAFT_MISSING_TERMINAL_MS = 24 * 60 * 60_000;

// Periodic reconciliation for parked slot jobs. Claim/report polling calls
// this, the reconcile timer below runs it even when every connector is dead,
// and status/health reads call reconcileOnRead, so a job can never stay
// waiting or running forever: flag rollback returns it to the legacy queue,
// a now-valid active slot resumes the same row, and a still-invalid slot
// re-parks it with the current reason and a backed-off retry time (refill,
// re-login, or reconnect is picked up on a later pass).
export function reconcileWaitingSlotJobs(now = Date.now()): { released: number; resumed: number; waiting: number } {
  // Expired running renders and charged queued/waiting rows fail terminally
  // on this path too, flag on or off: a connector that died mid-render must
  // not leave the draft `running` (or renderable again) indefinitely.
  sweepExpiredConnectorJobs(now);
  if (!accountSlotsEnabled()) {
    const released = releaseWaitingSlotJobs(now);
    // A queued job whose brief stays unreadable past the bound is failed
    // terminally instead of being scanned (and skipped) by every claim
    // forever. Younger ones stay queued: a transient workspace read
    // failure must not kill a renderable job.
    // Throttled: reading a brief decrypts the workspace, and a valid old
    // job must not cost that on every claim poll.
    if (now - (state.lastOldScan ?? 0) >= 5 * 60_000) {
      state.lastOldScan = now;
      for (const job of listOldQueuedConnectorJobs(now - DRAFT_MISSING_TERMINAL_MS)) {
        if (job.dueAt && job.dueAt > now) continue;
        if (!validBriefForClaim(briefForDraft(job.draftId))) {
          failUnclaimedConnectorJob(job.id, 'draft_not_found', now);
        }
      }
    }
    return { released, resumed: 0, waiting: 0 };
  }
  let resumed = 0;
  let waiting = 0;
  for (const job of listWaitingSlotJobs(now, true)) {
    const source = slotSourceForDraft(job.draftId);
    const waitedSince = job.slotWaitSince ?? job.createdAt;
    const pastBound = now - waitedSince >= DRAFT_MISSING_TERMINAL_MS;
    if (!source) {
      // Draft/workspace unreadable right now: keep waiting with a retry
      // while it may be transient, never duplicate a job that may not have
      // spent credits. Past the bound the draft is gone for good, so the
      // job fails terminally with a clear reason instead of parking
      // forever with no way out.
      if (pastBound) {
        failWaitingSlotJob(job.id, 'draft_not_found', now);
        continue;
      }
      reparkWaitingSlotJob(job.id, job.error ?? 'no_active_flow_slot', job.slotBusinessProfileId ?? undefined, now);
      waiting++;
      continue;
    }
    // A brief the connector would refuse must not resume into the claim
    // scan: it re-parks with its own visible reason (and the same terminal
    // bound) instead of claim -> refuse -> expire -> claim churn.
    if (!validBriefForClaim(briefForDraft(job.draftId))) {
      if (pastBound) {
        failWaitingSlotJob(job.id, 'brief_invalid', now);
        continue;
      }
      reparkWaitingSlotJob(job.id, 'brief_invalid', source.businessProfileId, now);
      waiting++;
      continue;
    }
    // Same plan source as the account-slots API/UI: this queue serves the
    // shared super-admin production workspace, so its effective plan
    // applies, not the stored workspace.plan (which defaults to Free and
    // would re-park a multi-slot workspace forever).
    const decision = queueFlowSlotConstraint(source.data, source.businessProfileId,
      { workspacePlan: source.planId, sharedProductionWorkspace: true }, now);
    if (decision.ok && !validSlotConstraint(decision.constraint)) {
      reparkWaitingSlotJob(job.id, 'slot_constraint_invalid', source.businessProfileId, now);
      waiting++;
    } else if (decision.ok) {
      if (resumeWaitingSlotJob(job.id, decision.constraint, now)) resumed++;
      else waiting++;
    } else {
      reparkWaitingSlotJob(job.id, decision.code, source.businessProfileId, now);
      waiting++;
    }
  }
  return { released: 0, resumed, waiting };
}

// ---- Periodic + on-read reconciliation ----
// There is no separate worker process for the queue, so the timer is armed
// lazily by the first queue/status touch and kept on globalThis (route
// bundles each see their own module copy). It is unref'd: it never keeps a
// shutting-down server alive, and every pass is the same idempotent
// reconcile the claim path runs. Boot code may also call
// ensureQueueReconcileTimer() directly so the sweep runs before any poll.
export const QUEUE_RECONCILE_INTERVAL_MS = 60_000;
const holder = globalThis as typeof globalThis & {
  __asikoQueueReconcile?: { timer?: ReturnType<typeof setInterval>; lastReadRun?: number; lastOldScan?: number };
};
const state = holder.__asikoQueueReconcile ??= {};

export function ensureQueueReconcileTimer(intervalMs = QUEUE_RECONCILE_INTERVAL_MS): boolean {
  if (state.timer) return false;
  state.timer = setInterval(() => {
    try { reconcileWaitingSlotJobs(); } catch { /* next pass retries */ }
  }, intervalMs);
  state.timer.unref?.();
  return true;
}

/**
 * Reconcile from a status/health read, throttled: with every connector dead
 * the dashboard still sweeps expired renders, releases waiting jobs after a
 * flag rollback, and resumes a refilled slot, instead of showing stale
 * states until a connector happens to poll.
 */
export function reconcileOnRead(now = Date.now(), throttleMs = 30_000):
  { released: number; resumed: number; waiting: number } | undefined {
  ensureQueueReconcileTimer();
  if (now - (state.lastReadRun ?? 0) < throttleMs) return undefined;
  state.lastReadRun = now;
  try { return reconcileWaitingSlotJobs(now); } catch { return undefined; }
}
