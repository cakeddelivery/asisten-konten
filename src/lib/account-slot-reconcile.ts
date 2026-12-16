import { slotSourceForDraft } from './connector-deliver';
import {
  listWaitingSlotJobs, releaseWaitingSlotJobs, reparkWaitingSlotJob, resumeWaitingSlotJob,
} from './connector-jobs';
import { accountSlotsEnabled, flowSlotConstraint } from './account-slot-queue';

// Periodic reconciliation for parked slot jobs. Claim/report polling calls
// this, so a job can never stay waiting forever: flag rollback returns it to
// the legacy queue, a now-valid active slot resumes the same row, and a
// still-invalid slot re-parks it with the current reason and a retry time
// (refill, re-login, or reconnect is picked up on a later pass).
export function reconcileWaitingSlotJobs(now = Date.now()): { released: number; resumed: number; waiting: number } {
  if (!accountSlotsEnabled()) {
    return { released: releaseWaitingSlotJobs(), resumed: 0, waiting: 0 };
  }
  let resumed = 0;
  let waiting = 0;
  for (const job of listWaitingSlotJobs(now, true)) {
    const source = slotSourceForDraft(job.draftId);
    if (!source) {
      // Draft/workspace unreadable right now: keep waiting with a retry,
      // never fail or duplicate a job that may not have spent credits.
      reparkWaitingSlotJob(job.id, job.error ?? 'no_active_flow_slot', job.slotBusinessProfileId ?? undefined, now);
      waiting++;
      continue;
    }
    const decision = flowSlotConstraint(source.data, source.businessProfileId, source.planId);
    if (decision.ok) {
      if (resumeWaitingSlotJob(job.id, decision.constraint)) resumed++;
      else waiting++;
    } else {
      reparkWaitingSlotJob(job.id, decision.code, source.businessProfileId, now);
      waiting++;
    }
  }
  return { released: 0, resumed, waiting };
}
