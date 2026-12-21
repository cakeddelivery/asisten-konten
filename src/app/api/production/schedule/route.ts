import { accessMode, authorizedHeaders, currentAccount, denied, privateHeaders } from '@/lib/private-access';
import { updateWorkspace } from '@/lib/workspace-store';
import { profileForDraft } from '@/lib/profiles';
import { activeTikTokAccountId, tiktokAccountIds } from '@/lib/tiktok';
import { flowClipDurations } from '@/lib/domain';
import { autoEnqueueScheduledDrafts } from '@/lib/production-scheduler';
import { ensureScheduledConnectorJob, regenerateHeldConnectorJob, retrySkippedConnectorJob } from '@/lib/connector-jobs';
import { durationForDraft, productionConfigForDraft, resolutionForDraft } from '@/lib/connector-deliver';
import { approveHeldPost, retryPost } from '@/lib/tiktok-direct-queue';
import { reviveSkippedStoryboardScenes } from '@/lib/storyboard-store';
import { rescheduleMissedPost } from '@/lib/production-scheduler';

function gate(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
}

// Queues one scheduled brief for automatic production. Idempotent: a brief that already has a live job is left alone.
export async function POST(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return Response.json(null, {status: 403});
  const body = await request.json().catch(() => null);
  const draftId = typeof body?.draftId === 'string' ? body.draftId : '';
  if (!/^[0-9a-f-]{36}$/i.test(draftId)) return Response.json({code: 'invalid_draft'}, {status: 400, headers: privateHeaders});
  const context = productionConfigForDraft(draftId);
  if (!context) return Response.json({code: 'draft_not_found'}, {status: 404, headers: privateHeaders});
  if (!context.draft.scheduledAt) return Response.json({code: 'draft_schedule_required'}, {status: 409, headers: privateHeaders});
  // "Coba posting lagi": a finished video whose post through the connector's Chrome stopped is posted again now.
  // "Setujui & posting": a culinary review held by its quality check is posted after the owner watched it.
  if (body?.approvePost === true) {
    try { return approveHeldPost(draftId) ? Response.json({ ok: true }, {headers: privateHeaders}) : Response.json({code: 'post_not_held'}, {status: 409, headers: privateHeaders}); }
    catch { return Response.json({code: 'production_schedule_unavailable'}, {status: 503, headers: privateHeaders}); }
  }
  // "Jadwalkan ulang": a finished video that missed its time is posted at a new time (one Asiko suggested).
  // "Regenerate": render a QC-held video again with the QC reason as the
  // repair prompt. The held post is superseded atomically, so the old
  // video can never also be approved/posted; the new render is QC'd again
  // on delivery and held again if it still fails.
  if (body?.regenerateHeld === true) {
    try {
      const duration = durationForDraft(draftId) ?? Number(context.draft.brief.duration) ?? 15;
      const resolution = resolutionForDraft(draftId) ?? context.draft.brief.resolution ?? '360p';
      const regenerated = regenerateHeldConnectorJob(draftId, duration, resolution,
        Math.max(Date.now(), Date.parse(context.draft.scheduledAt)));
      return regenerated ? Response.json({ ok: true, queued: 1, repairNote: regenerated.repairNote }, {headers: privateHeaders})
        : Response.json({code: 'post_not_held'}, {status: 409, headers: privateHeaders});
    } catch { return Response.json({code: 'production_schedule_unavailable'}, {status: 503, headers: privateHeaders}); }
  }
  if (body?.reschedulePost === true) {
    const at = typeof body.at === 'string' ? body.at : '';
    try { return rescheduleMissedPost(draftId, at) ? Response.json({ ok: true, scheduledAt: new Date(Date.parse(at)).toISOString() }, {headers: privateHeaders}) : Response.json({code: 'post_not_reschedulable'}, {status: 409, headers: privateHeaders}); }
    catch { return Response.json({code: 'production_schedule_unavailable'}, {status: 503, headers: privateHeaders}); }
  }
  if (body?.retryPost === true) {
    try {
      if (retryPost(draftId)) return Response.json({ ok: true }, {headers: privateHeaders});
      // Skipped at storyboard stage: no post/render job exists yet.
      // Owner retry revives scenes and queues production due now.
      const profile = context.productionProfiles.find(item => item.accountId === (context.draft.tiktokAccountId ?? '') && item.enabled);
      if (!profile) return Response.json({code: 'post_not_retryable'}, {status: 409, headers: privateHeaders});
      reviveSkippedStoryboardScenes(draftId, Date.now());
      ensureScheduledConnectorJob(draftId, Number(profile.duration), profile.resolution, [], Date.now());
      return Response.json({ ok: true, queued: 1 }, {headers: privateHeaders});
    }
    catch { return Response.json({code: 'production_schedule_unavailable'}, {status: 503, headers: privateHeaders}); }
  }
  const profile = context.productionProfiles.find(item => item.accountId === (context.draft.tiktokAccountId ?? '') && item.enabled);
  if (!profile) return Response.json({code: 'production_profile_missing'}, {status: 409, headers: privateHeaders});
  try {
    // "Coba lagi" after a render that failed once credits were spent: the scheduler does not retry those by itself.
    if (body?.retry === true) {
      // Manual owner retry is the ONLY way a skipped render revives.
      reviveSkippedStoryboardScenes(draftId, Date.now());
      if (retrySkippedConnectorJob(draftId)) return Response.json({ ok: true, scheduledAt: context.draft.scheduledAt, queued: 1 }, {headers: privateHeaders});
      ensureScheduledConnectorJob(draftId, Number(profile.duration), profile.resolution, [], Math.max(Date.now(), Date.parse(context.draft.scheduledAt)));
      return Response.json({ ok: true, scheduledAt: context.draft.scheduledAt, queued: 1 }, {headers: privateHeaders});
    }
    const result = autoEnqueueScheduledDrafts();
    return Response.json({ ok: true, scheduledAt: context.draft.scheduledAt, queued: result.created }, {headers: privateHeaders});
  } catch { return Response.json({code: 'production_schedule_unavailable'}, {status: 503, headers: privateHeaders}); }
}
// "Perbaiki": a scheduled brief that is tied to a TikTok account without production settings (or no longer
// connected) is moved to its business profile's TikTok account (or the active one), production settings are made
// for that account when missing, and the brief is queued.
export async function PATCH(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return Response.json(null, {status: 403});
  const account = currentAccount(request.headers)!;
  const body = await request.json().catch(() => null);
  const draftId = typeof body?.draftId === 'string' ? body.draftId : '';
  if (!/^[0-9a-f-]{36}$/i.test(draftId)) return Response.json({code: 'invalid_draft'}, {status: 400, headers: privateHeaders});
  const connected = tiktokAccountIds();
  const result = updateWorkspace(account, data => {
    const draft = data.drafts.find(item => item.id === draftId);
    if (!draft) return 'draft_not_found';
    if (!draft.scheduledAt) return 'draft_schedule_required';
    const linked = profileForDraft(data, draft).tiktokAccountId;
    const target = linked && connected.includes(linked) ? linked : activeTikTokAccountId();
    if (!target) return 'tiktok_not_connected';
    const profiles = data.productionProfiles ?? [];
    const existing = profiles.find(item => item.accountId === target);
    const duration = (flowClipDurations as readonly string[]).includes(draft.brief.duration) ? draft.brief.duration as '10' : '10';
    const productionProfiles = existing
      ? profiles.map(item => item.accountId === target ? { ...item, enabled: true } : item)
      : [...profiles, { accountId: target, videosPerDay: 1 as const, duration, resolution: draft.brief.resolution === '720p' ? '720p' as const : '360p' as const, recommendedTimes: ['19:00'], enabled: true }];
    return { ...data, productionProfiles, drafts: data.drafts.map(item => item.id === draftId ? { ...item, tiktokAccountId: target } : item) };
  });
  if (typeof result === 'string') return Response.json({code: result}, {status: result === 'conflict' ? 409 : 422, headers: privateHeaders});
  try {
    autoEnqueueScheduledDrafts();
    return Response.json({ ok: true }, {headers: privateHeaders});
  } catch { return Response.json({code: 'production_schedule_unavailable'}, {status: 503, headers: privateHeaders}); }
}
