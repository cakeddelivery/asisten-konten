import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { maxTikTokVideoBytes } from '@/lib/tiktok-video';
import { DeliveryError, qualityCheckJob } from '@/lib/connector-deliver';

// Visual check of a culinary review's shots (lib/food-qc), asked by the connector after Flow rendered them and before
// it delivers: a rejected shot can then be rendered again in the same Flow project. The connector sends the clips
// with their shot number; the look and the reference photo come from the stored draft and character.
const maxRequestBytes = 3 * maxTikTokVideoBytes + 16_384;
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const jobId = request.headers.get('x-asko-job') ?? '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(jobId)) return reply({ code: 'invalid_job' }, 400);
  if (!request.body || !request.headers.get('content-type')?.startsWith('multipart/form-data;')) return reply({ code: 'invalid_upload' }, 415);
  if (Number(request.headers.get('content-length') ?? 0) > maxRequestBytes) return reply({ code: 'too_large' }, 413);
  try {
    const reader = request.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxRequestBytes) { await reader.cancel(); return reply({ code: 'too_large' }, 413); }
      parts.push(value);
    }
    const form = await new Response(Buffer.concat(parts), { headers: { 'content-type': request.headers.get('content-type')! } }).formData();
    const clips = form.getAll('clip');
    const indexes = form.getAll('index').map(Number);
    if (clips.length < 1 || clips.length > 9 || clips.length !== indexes.length || new Set(indexes).size !== indexes.length ||
        !indexes.every(index => Number.isInteger(index) && index >= 0 && index < 9) ||
        !clips.every((clip): clip is File => clip instanceof File && clip.size > 0 && clip.size <= maxTikTokVideoBytes && clip.type === 'video/mp4')) {
      return reply({ code: 'invalid_clips' }, 422);
    }
    const bytes = await Promise.all(clips.map(clip => clip.arrayBuffer()));
    return reply(await qualityCheckJob(jobId, bytes.map((buffer, i) => ({ index: indexes[i], bytes: Buffer.from(buffer) })), undefined, request.headers.get('x-asko-lease')));
  } catch (error) {
    if (error instanceof DeliveryError) return reply({ code: error.message }, error.status);
    // ffmpeg missing or a clip it cannot read: the video is not checked, it is not stopped either.
    return reply({ checked: false, reason: 'qc_unavailable' });
  }
}
