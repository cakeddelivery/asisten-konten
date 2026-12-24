import { z } from 'zod';
import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import {
  attachSlotConstraint, claimConnectorJobById, clearSlotConstraint, completeConnectorJob,
  ensureConnectorJob, failConnectorJob, getConnectorJob, heartbeatConnectorJob,
  listClaimableConnectorJobs, listConnectorJobs, listConnectorJobsForDrafts, readConnectorMachineStatuses, recordBilling,
  recordConnectorStatus, recordSlotUse, releaseConnectorJob, verifyConnectorLease, waitConnectorJob,
  waitOrFailChargedConnectorJob,
} from '@/lib/connector-jobs';
import { ensureQueueReconcileTimer, reconcileOnRead, reconcileWaitingSlotJobs } from '@/lib/account-slot-reconcile';
import { briefForDraft, durationForDraft, productionConfigForDraft, productionExcludedAccounts, readyProductLook, resolutionForDraft, slotSourceForDraft, validBriefForClaim } from '@/lib/connector-deliver';
import { revokedAccountTombstone } from '@/lib/account-slots';
import { accountSlotsEnabled, activeSlotHealthyElsewhere, isSlotWaitCode, queueFlowSlotConstraint, slotAffinity, validSlotConstraint } from '@/lib/account-slot-queue';
import { flowClipDurations, flowCreditEstimate } from '@/lib/domain';
import { foodPlan } from '@/lib/food-plan';
import { claimCharacterJob, failCharacterJob, finishCharacterJob, heartbeatCharacterJob } from '@/lib/character-jobs';
import { claimStoryboardScene, failStoryboardScene, finishStoryboardScene, heartbeatStoryboardScene, storyboardGateForDraft } from '@/lib/storyboard-store';
import { browserAccountId, recordBrowserAccounts, validUsername } from '@/lib/browser-tiktok';
import { browserPostCover, claimBrowserPost, extendBrowserPostLease, finishBrowserPost, finishBrowserVerify, recordPostExpectation, sweepExpiredBrowserPosts } from '@/lib/tiktok-direct-queue';
import { browserPostPlan } from '@/lib/production-scheduler';
import { coverPhoto } from '@/lib/product-look';
import { sanitizeMachineName, sanitizeTikTokPublishUrl } from '@/lib/connector-resources';
import { higherPriorityMachine, machineBriefActive, machineReadyForPost, machineReadyForRender, machineReadyForStoryboard, priorityWaitDecision, type ConnectorMachineReport } from '@/lib/connector-machine-priority';
import { CONNECTOR_BRIEF_RELEASE } from '@/lib/connector-brief';
import { azkaLaneEnabled } from '@/lib/render-lanes/azka';

// PC-first machine priority: a lower-priority claimant waits while a
// higher-priority machine reports fresh and ready for this kind of work.
// Slot-affinity claims skip this: the bound active account decides.
const priorityWaits = (globalThis as typeof globalThis & { __asikoPriorityWaits?: Map<string, number> })
  .__asikoPriorityWaits ??= new Map<string, number>();
function priorityWait(claimant: string | undefined, kind: string, ready: (r: ConnectorMachineReport) => boolean) {
  try {
    const higher = higherPriorityMachine(claimant, readConnectorMachineStatuses(), ready);
    if (higher) {
      const now = Date.now();
      for (const [key, until] of priorityWaits)
        if (key.endsWith(':' + (claimant ?? 'unknown')) && until > now) return undefined;
    }
    // Bounded wait: after PRIORITY_WAIT_MAX_MS the fallback machine
    // claims anyway (atomic claim, no double work) instead of a ready-
    // on-paper PC starving the VPS forever.
    return priorityWaitDecision(priorityWaits, `${kind}:${claimant ?? 'unknown'}`, higher)
      ? Response.json({ code: 'no_job', waiting: 'higher_priority_machine_available' }, { headers: privateHeaders })
      : undefined;
  } catch { return undefined; }
}

// A claimant on an old brief is deferred only while a brief-active
// machine is fresh and ready for this kind of work: degraded old-machine
// production beats a total stop when every machine is old, but an old
// Desktop must not steal storyboard/post/proof work from the updated
// VPS (2026-12-20). The job is not parked or failed, just not handed out.
function outdatedClaimantWait(claimant: string | undefined, declaredRelease: number | undefined,
  ready: (r: ConnectorMachineReport) => boolean, kind = 'render') {
  try {
    const reports = readConnectorMachineStatuses();
    const mine = reports.find(r => claimant && r.machine.toLowerCase() === claimant.toLowerCase());
    const release = declaredRelease ?? mine?.release ?? 0;
    if (release >= CONNECTOR_BRIEF_RELEASE) return undefined;
    const active = reports.some(r => r.fresh && machineBriefActive(r)
      && (!claimant || r.machine.toLowerCase() !== claimant.toLowerCase()) && ready(r));
    if (!active) return undefined;
    // Storyboard is 0-credit and atomic: if the updated machine reports
    // ready but never claims, an old Desktop may draw after a bounded
    // wait instead of Mukena starving forever (2026-12-21).
    if (kind === 'storyboard' && !priorityWaitDecision(priorityWaits,
      `outdated-storyboard:${claimant ?? 'unknown'}`, claimant ?? 'updated-machine')) return undefined;
    return Response.json({ code: 'no_job', waiting: 'connector_outdated' }, { headers: privateHeaders });
  } catch { return undefined; }
}

const requestSchema = z.strictObject({
  draftId: z.uuid(),
  // Total video length in seconds, one of flowClipDurations (lib/domain.ts).
  duration: z.number().int().refine(value => flowClipDurations.some(seconds => seconds === String(value)), 'invalid_duration'),
  resolution: z.enum(['360p','720p']),
  profileIds: z.array(z.string().min(1).max(120)).min(1).max(10),
});
// Billing the connector forwards with fail/wait: only the known fields are
// read (unknown fields are stripped here and again by the server allowlist
// in recordBilling), so a cookie/session/token can never ride into the DB.
const billingSchema = z.object({
  charged: z.number().nonnegative().max(10_000_000).nullable().optional(),
  estimated: z.number().nonnegative().max(10_000_000).optional(),
  balanceAfter: z.number().nonnegative().max(10_000_000).optional(),
  retakes: z.number().nonnegative().max(10_000_000).optional(),
  account: z.string().min(1).max(254).optional(),
  projectUrl: z.string().max(500).optional(),
  usedSlotId: z.string().min(1).max(160).optional(),
  usedAccountRef: z.string().min(1).max(254).optional(),
  usedFallback: z.boolean().optional(),
  scenes: z.array(z.object({
    charged: z.number().nonnegative().optional(), estimated: z.number().nonnegative().optional(),
    credits: z.number().nonnegative().optional(), duration: z.number().nonnegative().optional(),
    index: z.number().int().nonnegative().optional(),
  })).max(20).optional(),
  qc: z.object({
    checked: z.boolean().optional(),
    failed: z.array(z.number().int().nonnegative()).max(20).optional(),
    retaken: z.array(z.number().int().nonnegative()).max(20).optional(),
  }).optional(),
});

// Actions the local connector calls while working on a job. `claim` takes no id: the server picks the next job.
const actionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('claim'),
    // Slot capability + affinity: a connector that understands slot
    // constraints declares it and lists the Flow accounts detected on its
    // own machine. Legacy connectors send neither and, while the slot flag
    // is on, are never handed a render job they would run on the wrong account.
    machine: z.string().min(1).max(80).optional(),
    connectorRelease: z.number().int().positive().max(9_999_999_999).optional(),
    connectorHash: z.string().regex(/^[0-9a-f]{12,16}$/i).optional(),
    briefVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/).optional(),
    capabilities: z.strictObject({ accountSlots: z.literal(1) }).optional(),
    flowAccounts: z.array(z.string().min(1).max(254)).max(200).optional(),
    // Detected (account, window) pairs, when the connector reports them:
    // a slot bound to a profileRef is then only claimed by that window.
    flowProfiles: z.array(z.strictObject({
      accountRef: z.string().min(1).max(254), profileRef: z.string().min(1).max(80),
      machine: z.string().min(1).max(80).optional(),
      // Readiness per window, when the connector reports it: only ready
      // accounts may claim (resting/age-gate/problem/under-funded leave the
      // job queued instead of claiming and parking it).
      credits: z.number().nonnegative().nullable().optional(),
      gate: z.string().min(1).max(60).optional(),
      problem: z.string().min(1).max(120).optional(),
      resting: z.boolean().optional(),
      restingUntil: z.number().int().nonnegative().optional(),
      status: z.string().min(1).max(40).optional() })).max(200).optional() }),
  z.strictObject({ action: z.literal('ensure_daily'), draftIds: z.array(z.uuid()).min(1).max(50), duration: z.number().int(), resolution: z.enum(['360p','720p']), profileIds: z.array(z.string()).max(10) }),
  // `leaseToken`: the token this claim was issued (claim response only).
  // Every mutation of a claimed job must present it; without it, or with a
  // previous owner's, the server refuses (fail-closed, also for jobs claimed
  // before lease tokens existed: their claim expires and a fresh claim
  // issues a token).
  z.strictObject({action:z.literal('get_brief'),id:z.uuid(),leaseToken:z.string().min(1).max(200).optional()}),
  z.strictObject({ action: z.literal('heartbeat'), id: z.uuid(), leaseToken: z.string().min(1).max(200).optional(),
    usedSlotId: z.string().min(1).max(160).optional(), usedAccountRef: z.string().min(1).max(254).optional(),
    usedFallback: z.boolean().optional() }),
  // Parked before any credit is spent: the active Flow slot cannot pay / is not ready.
  // From `running`, the wait must attest charged:0 and forward its billing;
  // without both the server fails the job for review instead of parking it.
  z.strictObject({ action: z.literal('wait'), id: z.uuid(), leaseToken: z.string().min(1).max(200).optional(),
    code: z.enum(['no_active_flow_slot','active_flow_slot_unconnected','active_flow_slot_insufficient','active_flow_slot_not_ready','flow_balance_wait']),
    charged: z.number().nonnegative().max(10_000_000).optional(),
    billing: billingSchema.optional() }),
  // The connector's own state, so a dashboard on another machine can show it (see /api/flow/status).
  z.strictObject({ action: z.literal('report'), status: z.record(z.string(), z.unknown()) }),
  z.strictObject({ action: z.literal('complete'), id: z.uuid(), leaseToken: z.string().min(1).max(200).optional(),
    usedSlotId: z.string().min(1).max(160).optional(), usedAccountRef: z.string().min(1).max(254).optional(),
    usedFallback: z.boolean().optional(), billing: billingSchema.optional() }),
  // Character pictures drawn in Google Flow (0 credits) for the Karakter page.
  // Post/character claims declare the same slot capability as render claims:
  // while the slot flag is on, a connector too old to understand slot
  // control is handed neither (it could move a window off the active
  // account or post without the slot checks).
  z.strictObject({ action: z.literal('claim_character'),
    machine: z.string().min(1).max(80).optional(), connectorRelease: z.number().int().min(0).max(9999999999).optional(),
    capabilities: z.strictObject({ accountSlots: z.literal(1) }).optional() }),
  z.strictObject({ action: z.literal('finish_character'), id: z.uuid(), image: z.string().min(40).max(17_000_000),
    leaseToken: z.string().min(1).max(200).optional() }),
  z.strictObject({ action: z.literal('fail_character'), id: z.uuid(), code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    leaseToken: z.string().min(1).max(200).optional() }),
  // Posting through the connector's Chrome window (TikTok Studio), for the TikTok accounts signed in there.
  z.strictObject({ action: z.literal('claim_post'), usernames: z.array(z.string().max(30)).min(1).max(20),
    machine: z.string().min(1).max(80).optional(), connectorRelease: z.number().int().min(0).max(9999999999).optional(),
    // verifyPost: this connector checks TikTok Studio before reposting an
    // uncertain outcome instead of posting blind (anti-double-post).
    capabilities: z.strictObject({ accountSlots: z.literal(1), verifyPost: z.literal(1).optional(), proofPost: z.literal(1).optional() }).optional() }),
  z.strictObject({ action: z.literal('finish_post'), id: z.uuid(), leaseToken: z.string().min(1).max(200).optional(),
    ok: z.boolean(), code: z.string().regex(/^[a-z0-9_]{1,60}$/).optional(),
    retry: z.boolean().optional(), url: z.url().max(300).optional(),
    // Safe failure detail from the connector: step name and letter counts
    // only (e.g. caption read X of Y). Caption text is never accepted here.
    step: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
    detail: z.string().regex(/^tahap [a-z0-9_]{1,40}(: caption terbaca \d+ dari \d+ (?:huruf|karakter))?$/).max(120).optional(),
    // true: the video was scheduled in TikTok Studio for the time it was given (scheduleAt), not posted now.
    scheduled: z.boolean().optional(), aiLabel: z.boolean().optional(), contentCheck: z.boolean().optional(), coverVerified: z.boolean().optional(),
    productVerified: z.boolean().optional(),
    proof: z.strictObject({ url: z.url().max(300).optional(), accountVerified: z.boolean().optional(),
      captionVerified: z.boolean().optional(), productVerified: z.boolean().optional(), aiLabelVerified: z.boolean().optional(), contentCheckVerified: z.boolean().optional() }).optional(),
    // Result of a verify claim (job.verify): what TikTok Studio showed.
    verified: z.enum(['found_posted', 'found_scheduled', 'absent', 'unknown']).optional() }),
  // Lease extension while a post/character job is still being worked on:
  // only the claim owner inside its lease may extend (lib checks atomically).
  z.strictObject({ action: z.literal('heartbeat_post'), id: z.uuid(),
    leaseToken: z.string().min(1).max(200).optional() }),
  z.strictObject({ action: z.literal('heartbeat_character'), id: z.uuid(),
    leaseToken: z.string().min(1).max(200).optional() }),
  // Storyboard scene stills + Flow thumbnail (0 image credits), drawn from
  // the real product photo and QC'd before any video credit is spent.
  z.strictObject({ action: z.literal('claim_storyboard'),
    machine: z.string().min(1).max(80).optional(), connectorRelease: z.number().int().min(0).max(9999999999).optional(),
    capabilities: z.strictObject({ accountSlots: z.literal(1) }).optional() }),
  z.strictObject({ action: z.literal('finish_storyboard'), id: z.uuid(), image: z.string().min(40).max(17_000_000),
    leaseToken: z.string().min(1).max(200).optional(),
    machine: z.string().min(1).max(80).optional(),
    connectorRelease: z.number().int().min(0).max(99999999).optional(),
    briefVersion: z.string().min(1).max(60).optional() }),
  z.strictObject({ action: z.literal('fail_storyboard'), id: z.uuid(), code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    leaseToken: z.string().min(1).max(200).optional() }),
  z.strictObject({ action: z.literal('heartbeat_storyboard'), id: z.uuid(),
    leaseToken: z.string().min(1).max(200).optional() }),
  // `billing` is optional: what Flow charged for the clips it finished before the job failed.
  z.strictObject({ action: z.literal('fail'), id: z.uuid(), leaseToken: z.string().min(1).max(200).optional(),
    code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    billing: billingSchema.optional() }),
]);

// The authoritative revoked-account list (hash tombstones only) rides on
// every claim/report answer, job or empty, so a connector learns a
// revocation even when there is no work — and an empty list authoritatively
// clears its exclusions after a deliberate re-bind. Omitted only when the
// production workspace cannot be read ("no news", keep the previous list).
const excludedField = () => {
  const excludedAccounts = productionExcludedAccounts();
  return excludedAccounts ? { excludedAccounts } : {};
};

function gate(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
}

export async function POST(request: Request) {
  const rejection = gate(request); if (rejection) return rejection;
  const body = await request.json().catch(() => undefined);
  if (body && typeof body === 'object' && 'action' in body) {
    const action = actionSchema.safeParse(body);
    if (!action.success) return Response.json({code:'invalid_action'}, {status:400,headers:privateHeaders});
    const a = action.data;
    // Machine names are sanitised identically on connector and server
    // (PC O'Brien -> PC O-Brien). A name that does not sanitise (a token
    // chunk) is refused explicitly here, so the connector surfaces it
    // instead of silently degrading to a legacy claim or stalling.
    if ('machine' in a && a.machine !== undefined) {
      const machine = sanitizeMachineName(a.machine);
      if (!machine) return Response.json({ code: 'machine_name_invalid' },
        { status: 400, headers: privateHeaders });
      a.machine = machine;
    }
    // Lane azka (mulai dari nol, keputusan Cak 2026-12-25): storyboard
    // Flow berhenti total. Connector VPS/PC tidak lagi menggambar/QC
    // scene lama; claim/finish/fail/heartbeat storyboard semua dijawab
    // no_job azka_lane. Posting TikTok (claim_post) tetap hidup.
    if (azkaLaneEnabled() && (a.action === 'claim_storyboard' || a.action === 'finish_storyboard'
      || a.action === 'fail_storyboard' || a.action === 'heartbeat_storyboard')) {
      return Response.json({ code: 'no_job', waiting: 'azka_lane', ...excludedField() }, { headers: privateHeaders });
    }
    if (a.action === 'ensure_daily') {
      const jobs = a.draftIds.map(draftId => ensureConnectorJob(draftId, a.duration, a.resolution, a.profileIds));
      // Read each product photo ahead of the render (in the background), so the claim does not wait for Gemini.
      for (const draftId of a.draftIds) void readyProductLook(draftId, 60_000);
      return Response.json({jobs},{headers:privateHeaders});
    }
    if(a.action==='get_brief'){
      const job=getConnectorJob(a.id);if(!job)return Response.json({code:'not_found'},{status:404,headers:privateHeaders});
      // The brief goes only to the connector that currently owns the lease:
      // a previous owner (claim expired, job reclaimed) gets nothing to render.
      if(!verifyConnectorLease(a.id,a.leaseToken))return Response.json({code:'lease_lost'},{status:409,headers:privateHeaders});
      const info=productionConfigForDraft(job.draftId);if(!info)return Response.json({code:'draft_not_found'},{status:404,headers:privateHeaders});
      if(!info.draft.scheduledAt)return Response.json({code:'draft_not_scheduled'},{status:409,headers:privateHeaders});
      await readyProductLook(job.draftId);
      return Response.json({...job,brief:briefForDraft(job.draftId),duration:durationForDraft(job.draftId)??job.duration,resolution:resolutionForDraft(job.draftId)??job.resolution},{headers:privateHeaders});
    }
    if (a.action === 'claim') {
      // Parked slot jobs are reconciled on every poll: rollback releases
      // them to the legacy queue, a valid active slot resumes the same row.
      // The periodic timer is armed here too, so reconciliation keeps
      // running even if every connector then dies.
      ensureQueueReconcileTimer();
      try { reconcileWaitingSlotJobs(); } catch { /* claim still proceeds */ }
      // Lane azka aktif (keputusan Cak 2026-12-25): render hanya dari
      // azka, claim render connector VPS/PC berhenti. Action posting
      // (report, claim_post, heartbeat) tetap hidup karena posting
      // TikTok keranjang kuning/label AI/cek konten masih lewat
      // browser connector; storyboard ditolak di atas.
      if (azkaLaneEnabled()) {
        return Response.json({ code: 'no_job', waiting: 'azka_lane', ...excludedField() }, { headers: privateHeaders });
      }
      const outdatedRender = outdatedClaimantWait(a.machine, a.connectorRelease, machineReadyForRender);
      if (outdatedRender) return outdatedRender;
      let slotJob: ReturnType<typeof getConnectorJob>;
      let waitingCode: string | undefined;
      // Everything a connector would refuse is validated BEFORE claiming:
      // brief shape, duration/resolution on offer, and a finite credit
      // estimate. A job that fails stays queued or parks with a visible
      // reason instead of claim -> refuse -> expire -> claim churn.
      const briefs = new Map<string, ReturnType<typeof briefForDraft>>();
      const briefOf = (draftId: string) => {
        if (!briefs.has(draftId)) briefs.set(draftId, briefForDraft(draftId));
        return briefs.get(draftId);
      };
      const claimableShape = (candidate: { draftId: string; duration: number; resolution: string }) => {
        const brief = briefOf(candidate.draftId);
        if (!validBriefForClaim(brief)) return undefined;
        const duration = durationForDraft(candidate.draftId) ?? candidate.duration;
        const resolution = resolutionForDraft(candidate.draftId) ?? candidate.resolution;
        if (!flowClipDurations.some(seconds => seconds === String(duration))) return undefined;
        if (resolution !== '360p' && resolution !== '720p') return undefined;
        // A culinary review has its own nine shots, so its credits come from that plan, not from the chosen length.
        const credits = foodPlan(brief, resolution)?.credits ?? flowCreditEstimate(String(duration), resolution);
        if (!Number.isFinite(credits) || credits <= 0) return undefined;
        return { brief, duration, resolution, credits };
      };
      const provenance = { machine: a.machine, release: a.connectorRelease, hash: a.connectorHash, briefVersion: a.briefVersion };
      if (accountSlotsEnabled()) {
        if (a.capabilities?.accountSlots !== 1) {
          return Response.json({ code: 'no_job', waiting: 'connector_capability_required', ...excludedField() }, { headers: privateHeaders });
        }
        // Machine affinity is mandatory while slot control is on: an unnamed
        // machine cannot prove it holds the active account, so it is handed
        // nothing (and nothing is parked on its behalf).
        if (!a.machine?.trim()) {
          return Response.json({ code: 'no_job', waiting: 'connector_machine_required', ...excludedField() }, { headers: privateHeaders });
        }
        // Scan past the first 20 candidates: jobs bound to another machine
        // stay queued and must not starve a later job this machine can
        // serve. Parking stays capped at 20 per poll, as before, so a long
        // queue of unservable jobs is parked gradually, not all at once.
        // Listing also sweeps expired running renders and charged rows, so
        // a dead render fails here exactly like on the legacy path.
        const decisions = new Map<string, ReturnType<typeof queueFlowSlotConstraint>>();
        let reports: ReturnType<typeof readConnectorMachineStatuses> | undefined;
        let parked = 0;
        const park = (candidateId: string, code: string, businessProfileId?: string) => {
          if (parked >= 20) return;
          const claimed = claimConnectorJobById(candidateId, Date.now(), a.machine);
          if (claimed && waitConnectorJob(claimed.id, code, undefined, businessProfileId, Date.now(),
              { leaseToken: claimed.leaseToken })) {
            waitingCode ??= code;
            parked++;
          }
        };
        for (const candidate of listClaimableConnectorJobs(Date.now(), 100)) {
          // Storyboard gate: no video credit before scene stills + thumbnail
          // pass QC (or owner approval, per profile mode).
          const gate = storyboardGateForDraft(candidate.draftId);
          if (!gate.ok) { waitingCode ??= gate.code; continue; }
          const source = slotSourceForDraft(candidate.draftId);
          // One plan source with the account-slots API/UI: the shared
          // super-admin production workspace uses its effective plan, not
          // the stored workspace.plan (Free by default).
          let decision = source ? decisions.get(source.businessProfileId) : undefined;
          if (source && !decision) {
            decision = queueFlowSlotConstraint(source.data, source.businessProfileId,
              { workspacePlan: source.planId, sharedProductionWorkspace: true });
            decisions.set(source.businessProfileId, decision);
          }
          if (!decision?.ok) {
            park(candidate.id, decision?.code ?? 'no_active_flow_slot', source?.businessProfileId);
            continue;
          }
          if (!validSlotConstraint(decision.constraint)) {
            park(candidate.id, 'slot_constraint_invalid', source?.businessProfileId);
            continue;
          }
          // Affinity first (without the credit estimate): this machine must
          // actually hold the active account (or an explicitly allowed
          // fallback) ready to render, on the bound machine and, when the
          // slot is bound to one, the bound profile window. Otherwise the
          // job stays queued for the machine that does, with the reason
          // named in the empty answer — and no brief is read for it.
          const affinityInput = { machine: a.machine, flowAccounts: a.flowAccounts,
            flowProfiles: a.flowProfiles?.map(profile => ({
              ...profile,
              machine: profile.machine ? sanitizeMachineName(profile.machine) : undefined,
            })) };
          let affinity = slotAffinity(decision.constraint, affinityInput);
          if (affinity.ok) {
            const shape = claimableShape(candidate);
            if (!shape) {
              park(candidate.id, 'brief_invalid', source?.businessProfileId);
              continue;
            }
            // Known balance below this job's estimate is not ready either.
            affinity = slotAffinity(decision.constraint, affinityInput, { creditsNeeded: shape.credits });
            if (affinity.ok && affinity.via === 'fallback') {
              // A fallback-only machine never jumps ahead of a healthy
              // active account on another fresh machine: the job waits for
              // that machine, and fallback may only take it once the active
              // report goes stale or stops being ready.
              reports ??= (() => { try { return readConnectorMachineStatuses(); } catch { return []; } })();
              if (activeSlotHealthyElsewhere(decision.constraint, reports, a.machine.trim(),
                { creditsNeeded: shape.credits })) {
                waitingCode ??= 'active_flow_slot_on_other_machine';
                continue;
              }
            }
          }
          if (!affinity.ok) {
            waitingCode ??= {
              machine_required: 'connector_machine_required',
              machine_mismatch: 'active_flow_slot_machine_mismatch',
              account_not_detected: 'active_flow_slot_not_detected',
              profile_not_detected: 'active_flow_slot_profile_not_detected',
              account_not_ready: 'active_flow_slot_not_ready',
            }[affinity.reason];
            continue;
          }
          const claimed = claimConnectorJobById(candidate.id, Date.now(), a.machine, provenance);
          if (!claimed) continue; // another connector won this row
          if (!attachSlotConstraint(claimed.id, decision.constraint, { leaseToken: claimed.leaseToken })) {
            releaseConnectorJob(claimed.id, Date.now(), { leaseToken: claimed.leaseToken });
            continue; // never hand out an unconstrained slot job
          }
          // Reads never carry the token; re-attach it for the claim response.
          slotJob = { ...(getConnectorJob(claimed.id) ?? claimed), leaseToken: claimed.leaseToken };
          break;
        }
        if (!slotJob) {
          return Response.json({ code: 'no_job', ...(waitingCode ? { waiting: waitingCode } : {}), ...excludedField() }, { headers: privateHeaders });
        }
      } else {
        const priority = priorityWait(a.machine, 'render', machineReadyForRender);
        if (priority) return priority;
        // Legacy pool, same pre-claim validation: a brief-less job is
        // skipped (later jobs still claim) and named, never handed out to
        // be refused by the connector guard every poll.
        for (const candidate of listClaimableConnectorJobs(Date.now(), 100)) {
          const gate = storyboardGateForDraft(candidate.draftId);
          if (!gate.ok) { waitingCode ??= gate.code; continue; }
          if (!claimableShape(candidate)) { waitingCode ??= 'brief_invalid'; continue; }
          const claimed = claimConnectorJobById(candidate.id, Date.now(), a.machine, provenance);
          if (!claimed) continue;
          slotJob = claimed;
          // Flag rollback: a stale constraint from the slot era is cleared so
          // the legacy pool really behaves as before.
          if (slotJob.slotId) { clearSlotConstraint(slotJob.id);
            slotJob = { ...(getConnectorJob(slotJob.id) ?? slotJob), leaseToken: claimed.leaseToken }; }
          break;
        }
        if (!slotJob) {
          return Response.json({ code: 'no_job', ...(waitingCode ? { waiting: waitingCode } : {}), ...excludedField() }, { headers: privateHeaders });
        }
      }
      const claimed = slotJob;
      // The draft's own length and resolution win: they may have been changed after the job was queued.
      const job = claimed ? { ...claimed, duration: durationForDraft(claimed.draftId) ?? claimed.duration, resolution: resolutionForDraft(claimed.draftId) ?? claimed.resolution } : undefined;
      // The brief is attached so the connector can write the prompt; it is read from the stored draft.
      if (job) await readyProductLook(job.draftId);
      const brief = job ? briefForDraft(job.draftId) : undefined;
      const resolution = job?.resolution === '720p' ? '720p' : '360p';
      // A culinary review has its own nine shots, so its credits come from that plan, not from the chosen length.
      const credits = job ? foodPlan(brief, resolution)?.credits ?? flowCreditEstimate(String(job.duration), resolution) : undefined;
      return Response.json(job ? { ...job, brief, credits, ...excludedField() } : { code: 'no_job', ...excludedField() }, { headers: privateHeaders });
    }
    if (a.action === 'claim_character') {
      if (accountSlotsEnabled() && a.capabilities?.accountSlots !== 1) {
        return Response.json({ code: 'no_job', ...excludedField() }, { headers: privateHeaders });
      }
      // Character pictures cost 0 credits, like storyboard stills: a
      // 5-credit balance must not gate them behind render readiness.
      const outdated = outdatedClaimantWait(a.machine, a.connectorRelease, machineReadyForStoryboard, 'storyboard');
      if (outdated) return outdated;
      const priority = priorityWait(a.machine, 'character', machineReadyForStoryboard);
      if (priority) return priority;
      const picture = claimCharacterJob();
      return Response.json(picture ? { ...picture, ...excludedField() }
        : { code: 'no_job', ...excludedField() }, { headers: privateHeaders });
    }
    if (a.action === 'finish_character') {
      const saved = finishCharacterJob(a.id, Buffer.from(a.image, 'base64'), a.leaseToken ?? null);
      return Response.json(saved, { status: 'error' in saved ? 422 : 200, headers: privateHeaders });
    }
    if (a.action === 'fail_character') return Response.json({ ok: failCharacterJob(a.id, a.code, a.leaseToken ?? null) }, { headers: privateHeaders });
    if (a.action === 'report') {
      // A status report is profiles/accounts/maintenance only; 32 KiB is
      // generous for that and bounds the scrubber's work per report.
      if (JSON.stringify(a.status).length > 32_768) return Response.json({code:'report_too_large'}, {status:413,headers:privateHeaders});
      // Stored allowlisted; TikTok adoption also reads the sanitized copy.
      let clean: ReturnType<typeof recordConnectorStatus>;
      try { clean = recordConnectorStatus(a.status); }
      catch (error) {
        if ((error as { code?: string })?.code === 'machine_name_invalid')
          return Response.json({ code: 'machine_name_invalid' },
            { status: 400, headers: privateHeaders });
        throw error;
      }
      ensureQueueReconcileTimer();
      try { sweepExpiredBrowserPosts(); } catch { /* scheduler tick retries */ }
      try { reconcileWaitingSlotJobs(); } catch { /* next poll retries */ }
      // The TikTok accounts signed in to the connector's Chrome windows become accounts Asiko can post to.
      recordBrowserAccounts(clean.machine ?? 'default', clean.tiktok);
      return Response.json({ok:true, ...excludedField()}, {headers:privateHeaders});
    }
    if (a.action === 'claim_post') {
      if (accountSlotsEnabled() && a.capabilities?.accountSlots !== 1) {
        return Response.json({ code: 'no_job', ...excludedField() }, { headers: privateHeaders });
      }
      // A revoked TikTok account is never handed a post, even when the
      // connector still offers its window and an old direct job is waiting:
      // the tombstone hash is checked server-side for every business
      // profile. (Revoking also marks those jobs review; this is the
      // second lock for jobs enqueued before the revocation.)
      const excluded = productionExcludedAccounts();
      const revoked = new Set((excluded ?? [])
        .filter(entry => entry.platform === 'tiktok').map(entry => entry.tombstone));
      const profileIds = [...new Set((excluded ?? [])
        .flatMap(entry => entry.businessProfileIds ?? []))];
      const usernames = a.usernames.filter(validUsername).filter(username =>
        !profileIds.some(profileId => revoked.has(
          revokedAccountTombstone('tiktok', profileId, browserAccountId(username)))));
      const outdated = outdatedClaimantWait(a.machine, a.connectorRelease, report => machineReadyForPost(report, usernames));
      if (outdated) return outdated;
      const priority = priorityWait(a.machine, 'post', report => machineReadyForPost(report, usernames));
      if (priority) return priority;
      const post = claimBrowserPost(usernames.map(browserAccountId), Date.now(), { verify: a.capabilities?.verifyPost === 1, connectorRelease: a.connectorRelease, machine: a.machine });
      if (!post) return Response.json({ code: 'no_job', ...(excluded ? { excludedAccounts: excluded } : {}) }, { headers: privateHeaders });
      if ('verify' in post && post.verify) {
        const plan = await browserPostPlan(post.draftId);
        recordPostExpectation(post.id, { username: post.account.slice('browser:'.length),
          productId: plan.product?.id, productName: plan.product?.name });
        return Response.json({ ...post, caption: post.caption || plan.caption || '',
          product: post.expectedProduct ?? plan.product,
          username: post.account.slice('browser:'.length), ...(excluded ? { excludedAccounts: excluded } : {}) }, { headers: privateHeaders });
      }
      const plan = await browserPostPlan(post.draftId);
      // `cover`: the product has a photo in Menu Produk, fetched from /api/connector/post-cover for the video's cover.
      recordPostExpectation(post.id, { username: post.account.slice('browser:'.length), productId: plan.product?.id, productName: plan.product?.name });
      const cover = !!browserPostCover(post.id, post.leaseToken)
        || (!!plan.coverProductId && !!coverPhoto(plan.coverProductId));
      return Response.json({ ...post, username: post.account.slice('browser:'.length), privacy: plan.privacy, product: plan.product, title: plan.title, cover, ...(excluded ? { excludedAccounts: excluded } : {}) }, { headers: privateHeaders });
    }
    if (a.action === 'finish_post') {
      if (a.verified) {
        const ok = finishBrowserVerify(a.id, a.verified, sanitizeTikTokPublishUrl(a.url), Date.now(), a.leaseToken ?? null, a.proof ? { ...a.proof, url: sanitizeTikTokPublishUrl(a.proof.url ?? a.url) } : undefined);
        return Response.json({ ok }, { status: ok ? 200 : 409, headers: privateHeaders });
      }
      const proof = a.proof ? { ...a.proof, url: sanitizeTikTokPublishUrl(a.proof.url ?? a.url) } : undefined;
      const ok = finishBrowserPost(a.id, a.ok ? { ok: true, url: sanitizeTikTokPublishUrl(a.url), scheduled: a.scheduled === true, aiLabel: a.aiLabel === true, contentCheck: a.contentCheck === true, coverVerified: a.coverVerified === true, productVerified: a.productVerified === true, proof }
        : { ok: false, code: a.code ?? 'browser_post_failed', retry: a.retry, step: a.step, detail: a.detail, aiLabel: a.aiLabel === true, contentCheck: a.contentCheck === true, coverVerified: a.coverVerified === true, productVerified: a.productVerified === true, proof },
        Date.now(), a.leaseToken ?? null);
      return Response.json({ ok }, { status: ok ? 200 : 409, headers: privateHeaders });
    }
    if (a.action === 'heartbeat_post') {
      return Response.json({ ok: extendBrowserPostLease(a.id, a.leaseToken ?? null) },
        { headers: privateHeaders });
    }
    if (a.action === 'claim_storyboard') {
      if (accountSlotsEnabled() && a.capabilities?.accountSlots !== 1) {
        return Response.json({ code: 'no_job', ...excludedField() }, { headers: privateHeaders });
      }
      // Own wait clock per claim kind: storyboard ticks must not reset
      // the render priority wait and starve the fallback machine.
      // Storyboard stills cost 0 credits: priority is judged by
      // storyboard readiness, not by a video balance (2026-12-21).
      const outdated = outdatedClaimantWait(a.machine, a.connectorRelease, machineReadyForStoryboard, 'storyboard');
      if (outdated) return outdated;
      const priority = priorityWait(a.machine, 'storyboard', machineReadyForStoryboard);
      if (priority) return priority;
      const scene = claimStoryboardScene(a.machine);
      return Response.json(scene ? { ...scene, ...excludedField() }
        : { code: 'no_job', ...excludedField() }, { headers: privateHeaders });
    }
    if (a.action === 'finish_storyboard') {
      const saved = await finishStoryboardScene(a.id, Buffer.from(a.image, 'base64'), a.leaseToken ?? null,
        { machine: a.machine, release: a.connectorRelease, briefVersion: a.briefVersion });
      return Response.json(saved, { status: 'error' in saved ? 422 : 200, headers: privateHeaders });
    }
    if (a.action === 'fail_storyboard') {
      const saved = await failStoryboardScene(a.id, a.code, a.leaseToken ?? null);
      // An outdated machine only drew this scene after its bounded wait
      // expired because the updated machine had not claimed. If it then
      // infra-fails (account switch/rest), its 10-minute release window
      // must not let it keep stealing scenes it cannot draw while the
      // updated machine is ready: re-arm the wait so the updated machine
      // gets the next window first (2026-12-21 Mukena). A successful draw
      // keeps the release; nothing here retries overdue work.
      if ('infra' in saved && saved.infra && saved.machine) {
        const claimant = readConnectorMachineStatuses()
          .find(r => r.machine.toLowerCase() === saved.machine!.toLowerCase());
        if (claimant && !machineBriefActive(claimant))
          for (const key of [...priorityWaits.keys()])
            if (key.toLowerCase() === `outdated-storyboard:${saved.machine.toLowerCase()}`)
              priorityWaits.delete(key);
      }
      return Response.json(saved, { status: 'error' in saved ? 422 : 200, headers: privateHeaders });
    }
    if (a.action === 'heartbeat_storyboard') {
      return Response.json({ ok: heartbeatStoryboardScene(a.id, a.leaseToken ?? null) },
        { headers: privateHeaders });
    }
    if (a.action === 'heartbeat_character') {
      return Response.json({ ok: heartbeatCharacterJob(a.id, a.leaseToken ?? null) },
        { headers: privateHeaders });
    }
    if (a.action === 'heartbeat') {
      const guard = { leaseToken: a.leaseToken ?? null };
      const ok = heartbeatConnectorJob(a.id, Date.now(), guard);
      // The starting account, validated against the constraint; the final
      // account at deliver/fail/complete overwrites it while non-terminal.
      // Only recorded once the lease itself was confirmed. A rejected
      // recording is NOT ok: the connector's pre-spend lease gate must
      // stop the render instead of spending on an unrecorded account
      // outside the constraint.
      if (ok && (a.usedSlotId || a.usedAccountRef)) {
        const recorded = recordSlotUse(a.id,
          { slotId: a.usedSlotId, accountRef: a.usedAccountRef, usedFallback: a.usedFallback }, guard);
        if (!recorded) return Response.json(
          { ok: false, code: 'used_account_rejected' }, { status: 409, headers: privateHeaders });
      }
      return Response.json({ok}, {headers:privateHeaders});
    }
    if (a.action === 'wait') {
      // Forwarded billing is recorded inside the wait transaction; a
      // running job without a charged:0 attestation fails for review.
      const result = waitOrFailChargedConnectorJob(a.id, a.code, undefined, undefined, Date.now(),
        { charged: a.charged, billing: a.billing, leaseToken: a.leaseToken ?? null });
      return Response.json({ok:result === 'waiting'}, {headers:privateHeaders});
    }
    if (a.action === 'complete') {
      const guard = { leaseToken: a.leaseToken ?? null };
      if (a.billing) recordBilling(a.id, a.billing, guard);
      const finalSlotId = a.usedSlotId ?? a.billing?.usedSlotId;
      const finalAccountRef = a.usedAccountRef ?? a.billing?.usedAccountRef ?? a.billing?.account;
      if (finalSlotId || finalAccountRef) recordSlotUse(a.id,
        { slotId: finalSlotId, accountRef: finalAccountRef, usedFallback: a.usedFallback ?? a.billing?.usedFallback }, guard);
      return Response.json({ok:completeConnectorJob(a.id, Date.now(), guard)}, {headers:privateHeaders});
    }
    // The charge is kept even for a failed job: those credits left the account all the same.
    // The final account is recorded (validated) before the job turns terminal.
    const guard = { leaseToken: a.leaseToken ?? null };
    if (a.billing) {
      recordBilling(a.id, a.billing, guard);
      const finalAccountRef = a.billing.usedAccountRef ?? a.billing.account;
      if (a.billing.usedSlotId || finalAccountRef) recordSlotUse(a.id,
        { slotId: a.billing.usedSlotId, accountRef: finalAccountRef, usedFallback: a.billing.usedFallback }, guard);
    }
    // A slot wait reported as fail by an older connector still parks from
    // claimed, or from running with forwarded charged:0 billing — unless
    // billing shows Flow already charged, or no attestation was forwarded:
    // then the job fails terminally for review instead of waiting to render
    // (and spend) again.
    if (isSlotWaitCode(a.code)) {
      return Response.json({ok:waitOrFailChargedConnectorJob(a.id, a.code, undefined, undefined, Date.now(),
        { billing: a.billing, leaseToken: a.leaseToken ?? null }) !== false}, {headers:privateHeaders});
    }
    return Response.json({ok:failConnectorJob(a.id, a.code, Date.now(), guard)}, {headers:privateHeaders});
  }
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) return Response.json({code:'invalid_job'}, {status:400,headers:privateHeaders});
  // The draft's own resolution wins: the video must match what the user picked and what they were told it costs.
  const resolution = resolutionForDraft(parsed.data.draftId) ?? parsed.data.resolution;
  const ensured = ensureConnectorJob(parsed.data.draftId, parsed.data.duration, resolution, parsed.data.profileIds);
  const id = ensured!.id;
  return Response.json(getConnectorJob(id),{status:202,headers:privateHeaders});
}

export async function GET(request: Request) {
  const rejection = gate(request); if (rejection) return rejection;
  // Status read: sweep/reconcile (throttled) so expired renders and waiting
  // jobs move even when no connector is polling.
  reconcileOnRead();
  const id = new URL(request.url).searchParams.get('id');
  if (id) {
    const job = getConnectorJob(id);
    return job ? Response.json(job,{headers:privateHeaders}) : Response.json({code:'not_found'},{status:404,headers:privateHeaders});
  }
  // Per-draft jobs for CCTV/Draft (audit 2026-12-21): a global latest-50
  // list let a draft's job fall out, so CCTV labelled it from nothing
  // while Draft had the canonical queue row.
  const drafts = new URL(request.url).searchParams.get('drafts');
  if (drafts) {
    const ids = drafts.split(',').map(value => value.trim())
      .filter(value => /^[0-9a-f-]{36}$/i.test(value)).slice(0, 500);
    return Response.json(listConnectorJobsForDrafts(ids),{headers:privateHeaders});
  }
  return Response.json(listConnectorJobs(),{headers:privateHeaders});
}
