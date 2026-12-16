import { z } from 'zod';
import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import {
  attachSlotConstraint, claimConnectorJob, claimConnectorJobById, clearSlotConstraint, completeConnectorJob,
  createConnectorJob, ensureConnectorJob, failConnectorJob, getConnectorJob, heartbeatConnectorJob,
  listClaimableConnectorJobs, listConnectorJobs, recordBilling, recordConnectorStatus, recordSlotUse,
  releaseConnectorJob, waitConnectorJob, waitOrFailChargedConnectorJob,
} from '@/lib/connector-jobs';
import { reconcileWaitingSlotJobs } from '@/lib/account-slot-reconcile';
import { briefForDraft, durationForDraft, productionConfigForDraft, readyProductLook, resolutionForDraft, slotSourceForDraft } from '@/lib/connector-deliver';
import { accountSlotsEnabled, isSlotWaitCode, queueFlowSlotConstraint, slotAffinity } from '@/lib/account-slot-queue';
import { flowClipDurations, flowCreditEstimate } from '@/lib/domain';
import { foodPlan } from '@/lib/food-plan';
import { claimCharacterJob, failCharacterJob, finishCharacterJob } from '@/lib/character-jobs';
import { browserAccountId, recordBrowserAccounts, validUsername } from '@/lib/browser-tiktok';
import { adoptBrowserAccount } from '@/lib/tiktok';
import { claimBrowserPost, finishBrowserPost } from '@/lib/tiktok-direct-queue';
import { browserPostPlan } from '@/lib/production-scheduler';
import { coverPhoto } from '@/lib/product-look';

const requestSchema = z.strictObject({
  draftId: z.uuid(),
  // Total video length in seconds, one of flowClipDurations (lib/domain.ts).
  duration: z.number().int().refine(value => flowClipDurations.some(seconds => seconds === String(value)), 'invalid_duration'),
  resolution: z.enum(['360p','720p']),
  profileIds: z.array(z.string().min(1).max(120)).min(1).max(10),
});
// Actions the local connector calls while working on a job. `claim` takes no id: the server picks the next job.
const actionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('claim'),
    // Slot capability + affinity: a connector that understands slot
    // constraints declares it and lists the Flow accounts detected on its
    // own machine. Legacy connectors send neither and, while the slot flag
    // is on, are never handed a render job they would run on the wrong account.
    machine: z.string().min(1).max(80).optional(),
    capabilities: z.strictObject({ accountSlots: z.literal(1) }).optional(),
    flowAccounts: z.array(z.string().min(1).max(254)).max(200).optional(),
    // Detected (account, window) pairs, when the connector reports them:
    // a slot bound to a profileRef is then only claimed by that window.
    flowProfiles: z.array(z.strictObject({
      accountRef: z.string().min(1).max(254), profileRef: z.string().min(1).max(80),
      machine: z.string().min(1).max(80).optional() })).max(200).optional() }),
  z.strictObject({ action: z.literal('ensure_daily'), draftIds: z.array(z.uuid()).min(1).max(50), duration: z.number().int(), resolution: z.enum(['360p','720p']), profileIds: z.array(z.string()).max(10) }),
  z.strictObject({action:z.literal('get_brief'),id:z.uuid()}),
  z.strictObject({ action: z.literal('heartbeat'), id: z.uuid(),
    usedSlotId: z.string().min(1).max(160).optional(), usedAccountRef: z.string().min(1).max(254).optional(),
    usedFallback: z.boolean().optional() }),
  // Parked before any credit is spent: the active Flow slot cannot pay / is not ready.
  z.strictObject({ action: z.literal('wait'), id: z.uuid(),
    code: z.enum(['no_active_flow_slot','active_flow_slot_unconnected','active_flow_slot_insufficient','active_flow_slot_not_ready']) }),
  // The connector's own state, so a dashboard on another machine can show it (see /api/flow/status).
  z.strictObject({ action: z.literal('report'), status: z.record(z.string(), z.unknown()) }),
  z.strictObject({ action: z.literal('complete'), id: z.uuid() }),
  // Character pictures drawn in Google Flow (0 credits) for the Karakter page.
  z.strictObject({ action: z.literal('claim_character') }),
  z.strictObject({ action: z.literal('finish_character'), id: z.uuid(), image: z.string().min(40).max(17_000_000) }),
  z.strictObject({ action: z.literal('fail_character'), id: z.uuid(), code: z.string().min(1).max(120) }),
  // Posting through the connector's Chrome window (TikTok Studio), for the TikTok accounts signed in there.
  z.strictObject({ action: z.literal('claim_post'), usernames: z.array(z.string().max(30)).min(1).max(20) }),
  z.strictObject({ action: z.literal('finish_post'), id: z.uuid(), ok: z.boolean(), code: z.string().regex(/^[a-z0-9_]{1,60}$/).optional(),
    retry: z.boolean().optional(), url: z.url().max(300).optional(),
    // Safe failure detail from the connector: step name and letter counts
    // only (e.g. caption read X of Y). Caption text is never accepted here.
    step: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
    detail: z.string().regex(/^tahap [a-z0-9_]{1,40}(: caption terbaca \d+ dari \d+ huruf)?$/).max(120).optional(),
    // true: the video was scheduled in TikTok Studio for the time it was given (scheduleAt), not posted now.
    scheduled: z.boolean().optional() }),
  // `billing` is optional: what Flow charged for the clips it finished before the job failed.
  z.strictObject({ action: z.literal('fail'), id: z.uuid(), code: z.string().min(1).max(120),
    billing: z.object({ charged: z.number().nonnegative().nullable().optional(), estimated: z.number().nonnegative().optional(),
      usedSlotId: z.string().min(1).max(160).optional(), usedAccountRef: z.string().min(1).max(254).optional(),
      usedFallback: z.boolean().optional() }).passthrough().optional() }),
]);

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
    if (a.action === 'ensure_daily') {
      const jobs = a.draftIds.map(draftId => ensureConnectorJob(draftId, a.duration, a.resolution, a.profileIds));
      // Read each product photo ahead of the render (in the background), so the claim does not wait for Gemini.
      for (const draftId of a.draftIds) void readyProductLook(draftId, 60_000);
      return Response.json({jobs},{headers:privateHeaders});
    }
    if(a.action==='get_brief'){
      const job=getConnectorJob(a.id);if(!job)return Response.json({code:'not_found'},{status:404,headers:privateHeaders});
      const info=productionConfigForDraft(job.draftId);if(!info)return Response.json({code:'draft_not_found'},{status:404,headers:privateHeaders});
      if(!info.draft.scheduledAt)return Response.json({code:'draft_not_scheduled'},{status:409,headers:privateHeaders});
      await readyProductLook(job.draftId);
      return Response.json({...job,brief:briefForDraft(job.draftId),duration:durationForDraft(job.draftId)??job.duration,resolution:resolutionForDraft(job.draftId)??job.resolution},{headers:privateHeaders});
    }
    if (a.action === 'claim') {
      // Parked slot jobs are reconciled on every poll: rollback releases
      // them to the legacy queue, a valid active slot resumes the same row.
      try { reconcileWaitingSlotJobs(); } catch { /* claim still proceeds */ }
      let slotJob: ReturnType<typeof claimConnectorJob>;
      let waitingCode: string | undefined;
      if (accountSlotsEnabled()) {
        if (a.capabilities?.accountSlots !== 1) {
          return Response.json({ code: 'no_job', waiting: 'connector_capability_required' }, { headers: privateHeaders });
        }
        // Machine affinity is mandatory while slot control is on: an unnamed
        // machine cannot prove it holds the active account, so it is handed
        // nothing (and nothing is parked on its behalf).
        if (!a.machine?.trim()) {
          return Response.json({ code: 'no_job', waiting: 'connector_machine_required' }, { headers: privateHeaders });
        }
        // Scan past the first 20 candidates: jobs bound to another machine
        // stay queued and must not starve a later job this machine can
        // serve. Parking stays capped at 20 per poll, as before, so a long
        // queue of unservable jobs is parked gradually, not all at once.
        // Listing also sweeps expired running renders and charged rows, so
        // a dead render fails here exactly like on the legacy path.
        const decisions = new Map<string, ReturnType<typeof queueFlowSlotConstraint>>();
        let parked = 0;
        for (const candidate of listClaimableConnectorJobs(Date.now(), 100)) {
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
            if (parked < 20) {
              const claimed = claimConnectorJobById(candidate.id);
              if (claimed) {
                waitConnectorJob(claimed.id, decision?.code ?? 'no_active_flow_slot', undefined, source?.businessProfileId);
                waitingCode = decision?.code ?? 'no_active_flow_slot';
                parked++;
              }
            }
            continue;
          }
          // Affinity: this machine must actually hold the active account
          // (or an explicitly allowed fallback), on the bound machine and,
          // when reported, the bound profile window. Otherwise the job
          // stays queued for the machine that does.
          const affinity = slotAffinity(decision.constraint,
            { machine: a.machine, flowAccounts: a.flowAccounts, flowProfiles: a.flowProfiles });
          if (!affinity.ok) continue;
          const claimed = claimConnectorJobById(candidate.id);
          if (!claimed) continue; // another connector won this row
          if (!attachSlotConstraint(claimed.id, decision.constraint)) {
            releaseConnectorJob(claimed.id); // never hand out an unconstrained slot job
            continue;
          }
          slotJob = getConnectorJob(claimed.id) ?? claimed;
          break;
        }
        if (!slotJob) {
          return Response.json({ code: 'no_job', ...(waitingCode ? { waiting: waitingCode } : {}) }, { headers: privateHeaders });
        }
      } else {
        slotJob = claimConnectorJob();
        // Flag rollback: a stale constraint from the slot era is cleared so
        // the legacy pool really behaves as before.
        if (slotJob?.slotId) { clearSlotConstraint(slotJob.id); slotJob = getConnectorJob(slotJob.id) ?? slotJob; }
      }
      const claimed = slotJob;
      // The draft's own length and resolution win: they may have been changed after the job was queued.
      const job = claimed ? { ...claimed, duration: durationForDraft(claimed.draftId) ?? claimed.duration, resolution: resolutionForDraft(claimed.draftId) ?? claimed.resolution } : undefined;
      // The brief is attached so the connector can write the prompt; it is read from the stored draft.
      if (job) await readyProductLook(job.draftId);
      const brief = job ? briefForDraft(job.draftId) : undefined;
      const resolution = job?.resolution === '360p' ? '360p' : '720p';
      // A culinary review has its own nine shots, so its credits come from that plan, not from the chosen length.
      const credits = job ? foodPlan(brief, resolution)?.credits ?? flowCreditEstimate(String(job.duration), resolution) : undefined;
      return Response.json(job ? { ...job, brief, credits } : { code: 'no_job' }, { headers: privateHeaders });
    }
    if (a.action === 'claim_character') return Response.json(claimCharacterJob() ?? { code: 'no_job' }, { headers: privateHeaders });
    if (a.action === 'finish_character') {
      const saved = finishCharacterJob(a.id, Buffer.from(a.image, 'base64'));
      return Response.json(saved, { status: 'error' in saved ? 422 : 200, headers: privateHeaders });
    }
    if (a.action === 'fail_character') return Response.json({ ok: failCharacterJob(a.id, a.code) }, { headers: privateHeaders });
    if (a.action === 'report') {
      if (JSON.stringify(a.status).length > 50_000) return Response.json({code:'report_too_large'}, {status:413,headers:privateHeaders});
      recordConnectorStatus(a.status);
      try { reconcileWaitingSlotJobs(); } catch { /* next poll retries */ }
      // The TikTok accounts signed in to the connector's Chrome windows become accounts Asiko can post to.
      const machine = typeof a.status.machine === 'string' ? a.status.machine : 'default';
      adoptBrowserAccount(recordBrowserAccounts(machine, a.status.tiktok));
      return Response.json({ok:true}, {headers:privateHeaders});
    }
    if (a.action === 'claim_post') {
      const post = claimBrowserPost(a.usernames.filter(validUsername).map(browserAccountId));
      if (!post) return Response.json({ code: 'no_job' }, { headers: privateHeaders });
      const plan = await browserPostPlan(post.draftId);
      // `cover`: the product has a photo in Menu Produk, fetched from /api/connector/post-cover for the video's cover.
      const cover = !!plan.coverProductId && !!coverPhoto(plan.coverProductId);
      return Response.json({ ...post, username: post.account.slice('browser:'.length), privacy: plan.privacy, product: plan.product, title: plan.title, cover }, { headers: privateHeaders });
    }
    if (a.action === 'finish_post') {
      const ok = finishBrowserPost(a.id, a.ok ? { ok: true, url: a.url && /^https:\/\/www\.tiktok\.com\//.test(a.url) ? a.url : undefined, scheduled: a.scheduled === true }
        : { ok: false, code: a.code ?? 'browser_post_failed', retry: a.retry, step: a.step, detail: a.detail });
      return Response.json({ ok }, { status: ok ? 200 : 409, headers: privateHeaders });
    }
    if (a.action === 'heartbeat') {
      if (a.usedSlotId || a.usedAccountRef) recordSlotUse(a.id, { slotId: a.usedSlotId, accountRef: a.usedAccountRef, usedFallback: a.usedFallback });
      return Response.json({ok:heartbeatConnectorJob(a.id)}, {headers:privateHeaders});
    }
    if (a.action === 'wait') return Response.json({ok:waitConnectorJob(a.id, a.code)}, {headers:privateHeaders});
    if (a.action === 'complete') return Response.json({ok:completeConnectorJob(a.id)}, {headers:privateHeaders});
    // The charge is kept even for a failed job: those credits left the account all the same.
    if (a.billing) {
      recordBilling(a.id, { charged: a.billing.charged ?? null, estimated: a.billing.estimated ?? null });
      if (a.billing.usedSlotId || a.billing.usedAccountRef) recordSlotUse(a.id,
        { slotId: a.billing.usedSlotId, accountRef: a.billing.usedAccountRef, usedFallback: a.billing.usedFallback });
    }
    // A slot wait reported as fail by an older connector still parks —
    // unless billing above shows Flow already charged: then the job fails
    // terminally for review instead of waiting to render (and spend) again.
    if (isSlotWaitCode(a.code)) {
      return Response.json({ok:waitOrFailChargedConnectorJob(a.id, a.code) !== false}, {headers:privateHeaders});
    }
    return Response.json({ok:failConnectorJob(a.id, a.code)}, {headers:privateHeaders});
  }
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) return Response.json({code:'invalid_job'}, {status:400,headers:privateHeaders});
  // The draft's own resolution wins: the video must match what the user picked and what they were told it costs.
  const resolution = resolutionForDraft(parsed.data.draftId) ?? parsed.data.resolution;
  const { id } = createConnectorJob(parsed.data.draftId, parsed.data.duration, resolution, parsed.data.profileIds);
  return Response.json(getConnectorJob(id),{status:202,headers:privateHeaders});
}

export async function GET(request: Request) {
  const rejection = gate(request); if (rejection) return rejection;
  const id = new URL(request.url).searchParams.get('id');
  if (id) {
    const job = getConnectorJob(id);
    return job ? Response.json(job,{headers:privateHeaders}) : Response.json({code:'not_found'},{status:404,headers:privateHeaders});
  }
  return Response.json(listConnectorJobs(),{headers:privateHeaders});
}
