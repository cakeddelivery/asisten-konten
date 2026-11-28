import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { maxTikTokVideoBytes } from '@/lib/tiktok-video';

import { assembleVideo } from '@/lib/assemble-video';
import { editStyle } from '@/lib/edit-style';
import { GET as readWorkspace } from '@/app/dashboard/workspace-data/route';
const maxRequestBytes = maxTikTokVideoBytes + 16_384;
let assembling = false;

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return new Response(null, { status: 403 });
  if (assembling) return new Response(null, { status: 429 });
  if (!request.body || !request.headers.get('content-type')?.startsWith('multipart/form-data;')) {
    return new Response(null, { status: 415 });
  }

  assembling = true;
  try {
    const reader = request.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxRequestBytes) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      parts.push(value);
    }
    const form = await new Response(Buffer.concat(parts), {
      headers: { 'content-type': request.headers.get('content-type')! },
    }).formData();
    const clips = form.getAll('clip');
    if (clips.length < 1 || clips.length > 3 ||
        !clips.every((clip): clip is File => clip instanceof File && clip.size > 0 && clip.type === 'video/mp4')) {
      return new Response(null, { status: 422 });
    }

    const draftId = form.get('draft');
    const snapshot = await readWorkspace(request);
    if (!snapshot.ok) return snapshot;
    const { data } = await snapshot.json();
    const draft = data.drafts.find((item: {id: string}) => item.id === draftId);
    if (!draft) return new Response(null, { status: 404 });
    const video = await assembleVideo(clips, editStyle(draft.brief.persona, draft.brief.tone).fade);
    if (video.length > maxTikTokVideoBytes) return new Response(null, { status: 413 });
    return new Response(new Uint8Array(video), { headers: { ...privateHeaders, 'Content-Type': 'video/mp4' } });
  } catch (error) {
    const missingBinary = (error as NodeJS.ErrnoException).code === 'ENOENT';
    return new Response(null, { status: missingBinary ? 503 : 422 });
  } finally {
    assembling = false;
  }
}
