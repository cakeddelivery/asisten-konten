import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { browserPostCover, browserPostDraftId } from '@/lib/tiktok-direct-queue';
import { browserPostPlan } from '@/lib/production-scheduler';
import { coverPhoto } from '@/lib/product-look';
import { renderCoverArt } from '@/lib/cover-art';
import { storyboardThumbnail } from '@/lib/storyboard-store';

// Unique authentic cover for this draft: real product photo (aspect untouched) composited
// server-side with a short hook inside TikTok's safe zone. Raw photo only if ffmpeg fails.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return Response.json({ code: 'invalid_job' }, { status: 400, headers: privateHeaders });
  const draftId = browserPostDraftId(id, request.headers.get('x-asko-lease'));
  if (!draftId) return Response.json({ code: 'not_found' }, { status: 404, headers: privateHeaders });
  // Cover final brief terkunci (krem arch dari frame hasil video, sama
  // dengan thumbnail 0,1 detik di video) menang atas thumbnail storyboard.
  const lockedCover = browserPostCover(id, request.headers.get('x-asko-lease'));
  if (lockedCover) {
    return new Response(new Uint8Array(lockedCover.bytes), { headers: { ...privateHeaders,
      'content-type': lockedCover.mime, 'content-length': String(lockedCover.bytes.length),
      'x-asiko-cover': 'locked-brief' } });
  }
  const plan = await browserPostPlan(draftId);
  // The Flow-drawn thumbnail (real product photo as reference, hook text in
  // the safe zone, QC-passed or owner-approved) wins; the unique server
  // composite below is the fallback when Flow thumbnailing failed.
  const thumbnail = storyboardThumbnail(draftId);
  if (thumbnail) {
    return new Response(new Uint8Array(thumbnail.bytes), { headers: { ...privateHeaders,
      'content-type': thumbnail.mime, 'content-length': String(thumbnail.bytes.length),
      'x-asiko-cover': thumbnail.source === 'flow' ? 'flow-thumbnail' : 'storyboard-fallback' } });
  }
  const photo = coverPhoto(plan.coverProductId);
  if (!photo) return Response.json({ code: 'no_cover' }, { status: 404, headers: privateHeaders });
  try {
    const cover = await renderCoverArt(photo, { seed: plan.coverSeed, title: plan.title, caption: plan.coverCaption, goal: plan.coverGoal });
    return new Response(new Uint8Array(cover.bytes), { headers: { ...privateHeaders, 'content-type': cover.mime,
      'content-length': String(cover.bytes.length), 'x-asiko-cover': 'unique-safe-zone' } });
  } catch {
    return new Response(new Uint8Array(photo.bytes), { headers: { ...privateHeaders, 'content-type': photo.mime,
      'content-length': String(photo.bytes.length), 'x-asiko-cover': 'raw-fallback' } });
  }
}
