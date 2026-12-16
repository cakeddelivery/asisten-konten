import { slotSourceForDraft } from './connector-deliver';
import {
  failWaitingSlotJob, listWaitingSlotJobs, releaseWaitingSlotJobs, reparkWaitingSlotJob,
  resumeWaitingSlotJob, sweepExpiredConnectorJobs,
} from './connector-jobs';
import { accountSlotsEnabled, queueFlowSlotConstraint } from './account-slot-queue';

// A waiting job whose draft/workspace stays unreadable this long is failed
// terminally as draft_not_found instead of re-parking forever: a day is far
// past any transient read failure, and the owner can still press
// "Coba lagi" if the draft comes back. Insufficient-balance waits have no
// such bound (a refill may take days; their retry backs off instead).
export const DRAFT_MISSING_TERMINAL_MS = 24 * 60 * 60_000;

// Periodic reconciliation for parked slot jobs. Claim/report polling calls
// this, so a job can never stay waiting forever: flag rollback returns it to
// the legacy queue, a now-valid active slot resumes the same row, and a
// still-invalid slot re-parks it with the current reason and a backed-off
// retry time (refill, re-login, or reconnect is picked up on a later pass).
export function reconcileWaitingSlotJobs(now = Date.now()): { released: number; resumed: number; waiting: number } {
  // Expired running renders and charged queued/waiting rows fail terminally
  // on this path too, flag on or off: a connector that died mid-render must
  // not leave the draft `running` (or renderable again) indefinitely.
  sweepExpiredConnectorJobs(now);
  if (!accountSlotsEnabled()) {
    return { released: releaseWaitingSlotJobs(now), resumed: 0, waiting: 0 };
  }
  let resumed = 0;
  let waiting = 0;
  for (const job of listWaitingSlotJobs(now, true)) {
    const source = slotSourceForDraft(job.draftId);
    if (!source) {
      // Draft/workspace unreadable right now: keep waiting with a retry
      // while it may be transient, never duplicate a job that may not have
      // spent credits. Past the bound the draft is gone for good, so the
      // job fails terminally with a clear reason instead of parking
      // forever with no way out.
      const waitedSince = job.slotWaitSince ?? job.createdAt;
      if (now - waitedSince >= DRAFT_MISSING_TERMINAL_MS) {
        failWaitingSlotJob(job.id, 'draft_not_found', now);
        continue;
      }
      reparkWaitingSlotJob(job.id, job.error ?? 'no_active_flow_slot', job.slotBusinessProfileId ?? undefined, now);
      waiting++;
      continue;
    }
    // Same plan source as the account-slots API/UI: this queue serves the
    // shared super-admin production workspace, so its effective plan
    // applies, not the stored workspace.plan (which defaults to Free and
    // would re-park a multi-slot workspace forever).
    const decision = queueFlowSlotConstraint(source.data, source.businessProfileId,
      { workspacePlan: source.planId, sharedProductionWorkspace: true }, now);
    if (decision.ok) {
      if (resumeWaitingSlotJob(job.id, decision.constraint, now)) resumed++;
      else waiting++;
    } else {
      reparkWaitingSlotJob(job.id, decision.code, source.businessProfileId, now);
      waiting++;
    }
  }
  return { released: 0, resumed, waiting };
}
