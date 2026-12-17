import { z } from 'zod';
import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { storyboardForDraft } from '@/lib/storyboard';
import {
  approveStoryboardScene, ensureStoryboard, regenerateStoryboardScene, storyboardApplies,
  storyboardGateForDraft, storyboardModeForDraft, storyboardSceneImage, storyboardScenes,
} from '@/lib/storyboard-store';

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

const actionSchema = z.strictObject({
  action: z.enum(['approve', 'regenerate']), sceneId: z.uuid(),
});

// Owner decision per scene: approve (unlocks even an unverified/QC-fix still)
// or regenerate (new variant drawn in Flow and QC'd again).
export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const body = await request.json().catch(() => undefined);
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) return Response.json({ code: 'invalid_action' }, { status: 400, headers: privateHeaders });
  const ok = parsed.data.action === 'approve'
    ? approveStoryboardScene(parsed.data.sceneId)
    : regenerateStoryboardScene(parsed.data.sceneId);
  return Response.json({ ok }, { status: ok ? 200 : 409, headers: privateHeaders });
}
