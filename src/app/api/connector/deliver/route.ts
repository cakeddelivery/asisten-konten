import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { maxTikTokVideoBytes } from '@/lib/tiktok-video';
import { DeliveryError, deliverConnectorJob } from '@/lib/connector-deliver';
import { recordBilling } from '@/lib/connector-jobs';
import { parseQcSummary } from '@/lib/food-qc';

// Called by the local Flow connector once a job's clips are rendered. The connector sends only the clips:
// caption, schedule and duration come from the stored draft, never from the request body.
// Up to nine clips (a culinary review); a TikTok-sized video in all is plenty for nine short 720p clips.
const maxRequestBytes = 3 * maxTikTokVideoBytes + 16_384;
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const jobId = request.headers.get('x-asko-job') ?? '';
  // The lease token of the claim that rendered these clips: only that
  // connector may deliver them (or record their billing).
  const leaseToken = request.headers.get('x-asko-lease');
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(jobId)) return reply({ code: 'invalid_job' }, 400);
  if (!request.body || !request.headers.get('content-type')?.startsWith('multipart/form-data;')) {
    return reply({ code: 'invalid_upload' }, 415);
  }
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
    const form = await new Response(Buffer.concat(parts), {
      headers: { 'content-type': request.headers.get('content-type')! },
    }).formData();
    const clips = form.getAll('clip');
    const durations = form.getAll('duration').map(Number);
    if (clips.length < 1 || clips.length > 9 || clips.length !== durations.length || !durations.every(Number.isFinite) ||
        !clips.every((clip): clip is File => clip instanceof File && clip.size > 0 && clip.size <= maxTikTokVideoBytes && clip.type === 'video/mp4')) {
      return reply({ code: 'invalid_clips' }, 422);
    }
    const bytes = await Promise.all(clips.map(clip => clip.arrayBuffer()));
    // Not an MP4 at all (no ftyp box): final refusal, never a 3-day
    // pending retry of clips assemble can never accept.
    if (!bytes.every(buffer => buffer.byteLength > 12
      && Buffer.from(buffer.slice(4, 8)).toString('ascii') === 'ftyp'))
      return reply({ code: 'invalid_clips' }, 422);
    // Record what Flow charged before anything else: the credits are spent the moment the video rendered, so the
    // charge must be kept even if the delivery below is refused. Billing is extra information, so a malformed or
    // oversized one is ignored rather than failing a delivery whose video is already paid for.
    let billing: Record<string, unknown> | undefined;
    try {
      const billingText = form.get('billing');
      const parsed = typeof billingText === 'string' && billingText.length < 20_000 ? JSON.parse(billingText) : undefined;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { billing = parsed; recordBilling(jobId, billing, { leaseToken }); }
    } catch { /* kept going on purpose: the clips matter more than the billing note */ }
    // The visual check's outcome (culinary review only): shots that still failed after a retake hold the video.
    let qc;
    try { const text = form.get('qc'); qc = typeof text === 'string' && text.length < 20_000 ? parseQcSummary(JSON.parse(text)) : undefined; } catch { qc = undefined; }
    // Forward billing so the final account that really rendered is recorded
    // (validated against the slot constraint) before the job completes.
    const result = await deliverConnectorJob(jobId, bytes.map((buffer, index) => ({ bytes: Buffer.from(buffer), duration: durations[index] })), qc,
      { leaseToken, ...(billing ? { billing } : {}) });
    return reply(result, 202);
  } catch (error) {
    if (error instanceof DeliveryError) return reply({ code: error.message }, error.status);
    const missingBinary = (error as NodeJS.ErrnoException).code === 'ENOENT';
    // Assemble/cover/subtitle trouble is transient from the connector's
    // side: 503 keeps the paid clips pending for an automatic retry
    // instead of discarding them and parking the job on the owner.
    return reply({ code: missingBinary ? 'ffmpeg_unavailable' : 'assemble_failed' }, 503);
  }
}
