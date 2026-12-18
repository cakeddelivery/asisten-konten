import { z } from 'zod';
import { accessMode, authorizedHeaders, denied, privateHeaders, sameOriginWrite } from '@/lib/private-access';
import { storyboardForDraft } from '@/lib/storyboard';
import {
  approveStoryboardDraft, approveStoryboardScene, ensureStoryboard, regenerateBlockingStoryboardScenes, regenerateStoryboardScene, storyboardApplies,
  storyboardGateForDraft, storyboardModeForDraft, storyboardSceneImage, storyboardScenes,
} from '@/lib/storyboard-store';
import { autoEnqueueScheduledDrafts } from '@/lib/production-scheduler';

// The storyboard of one saved draft: the script rows Flow gets, plus the
// per-scene stills + Flow thumbnail drawn from the real product photo, their
// QC/owner status and whether the video render is still locked.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const url = new URL(request.url);
  const sceneId = url.searchParams.get('scene') ?? '';
  if (sceneId) {
    if (!/^[0-9a-f-]{36}$/i.test(sceneId)) return Response.json({ code: 'invalid_scene' }, { status: 400, headers: privateHeaders });
    const image = storyboardSceneImage(sceneId);
    if (!image) return Response.json({ code: 'not_found' }, { status: 404, headers: privateHeaders });
    return new Response(new Uint8Array(image.bytes), { headers: { ...privateHeaders,
      'content-type': image.mime, 'content-length': String(image.bytes.length), 'cache-control': 'private, no-store' } });
  }
  const draftId = url.searchParams.get('draft') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(draftId)) return Response.json({ code: 'invalid_draft' }, { status: 400, headers: privateHeaders });
  try {
    const storyboard = storyboardForDraft(draftId);
    if (!storyboard) return Response.json({ code: 'storyboard_unavailable' }, { status: 404, headers: privateHeaders });
    const applies = storyboardApplies(draftId);
    const scenes = applies ? ensureStoryboard(draftId) : storyboardScenes(draftId);
    return Response.json({
      ...storyboard, applies, mode: storyboardModeForDraft(draftId),
      gate: storyboardGateForDraft(draftId),
      scenes: scenes.map(scene => ({ ...scene,
        image: scene.hasImage ? `/api/production/storyboard?scene=${scene.id}&v=${scene.updatedAt}` : undefined })),
    }, { headers: privateHeaders });
  } catch {
    return Response.json({ code: 'storyboard_unavailable' }, { status: 503, headers: privateHeaders });
  }
}

const actionSchema = z.union([
  z.strictObject({ action: z.enum(['approve', 'regenerate']), sceneId: z.uuid() }),
  // Direct actions from the waiting reason: approve the whole storyboard,
  // regenerate only the blocking scenes, or render now once the gate is open.
  z.strictObject({ action: z.enum(['approve_all', 'regenerate_blocking', 'render_now']), draftId: z.uuid() }),
]);

// Owner decision per scene: approve (unlocks even an unverified/QC-fix still)
// or regenerate (new variant drawn in Flow and QC'd again).
export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  if (!sameOriginWrite(request)) return denied(403);
  const body = await request.json().catch(() => undefined);
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) return Response.json({ code: 'invalid_action' }, { status: 400, headers: privateHeaders });
  let ok = false;
  let gate: ReturnType<typeof storyboardGateForDraft> | undefined;
  if (parsed.data.action === 'approve') ok = approveStoryboardScene(parsed.data.sceneId);
  else if (parsed.data.action === 'regenerate') ok = regenerateStoryboardScene(parsed.data.sceneId);
  else {
    const draftId = 'draftId' in parsed.data ? parsed.data.draftId : '';
    ensureStoryboard(draftId);
    if (parsed.data.action === 'approve_all') ok = approveStoryboardDraft(draftId);
    else if (parsed.data.action === 'regenerate_blocking') ok = regenerateBlockingStoryboardScenes(draftId) > 0;
    else ok = true; // render_now: gate checked below, queue kicked either way
    gate = storyboardGateForDraft(draftId);
    if (parsed.data.action === 'render_now') ok = gate.ok;
  }
  // Owner approval opens the gate: kick the scheduler NOW so the queue moves
  // immediately instead of waiting for the next instrumentation cycle.
  let created = 0;
  if (ok) { try { created = autoEnqueueScheduledDrafts().created; } catch { /* scheduler cycle will retry */ } }
  return Response.json({ ok, created, ...(gate ? { gate } : {}) }, { status: ok ? 200 : 409, headers: privateHeaders });
}
