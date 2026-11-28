import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { autoEnqueueScheduledDrafts } from '@/lib/production-scheduler';
import { productionConfigForDraft } from '@/lib/connector-deliver';

function gate(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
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
  const profile = context.productionProfiles.find(item => item.accountId === (context.draft.tiktokAccountId ?? '') && item.enabled);
  if (!profile) return Response.json({code: 'production_profile_missing'}, {status: 409, headers: privateHeaders});
  try {
    const result = autoEnqueueScheduledDrafts();
    return Response.json({ ok: true, scheduledAt: context.draft.scheduledAt, queued: result.created }, {headers: privateHeaders});
  } catch { return Response.json({code: 'production_schedule_unavailable'}, {status: 503, headers: privateHeaders}); }
}