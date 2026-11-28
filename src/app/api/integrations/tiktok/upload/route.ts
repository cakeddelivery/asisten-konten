import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { saveUpload, tiktokConfig, tiktokUploadToken, uploadHistory } from '@/lib/tiktok';
import { maxTikTokVideoBytes } from '@/lib/tiktok-video';

function result(code: string, status: number) {
  return Response.json({ code }, { status, headers: privateHeaders });
}

export function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  try {
    return Response.json(uploadHistory().map(({ accountId: _, ...record }) => record), { headers: privateHeaders });
  } catch {
    return result('history_unavailable', 503);
  }
}

export async function POST(request: Request) {
  const config = tiktokConfig();
  if (accessMode() !== 'private' || !config) return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  if (request.headers.get('origin') !== config.origin) return result('invalid_origin', 403);
  if (request.headers.get('content-type') === 'application/json') {
    try {
      const { publishId } = await request.json();
      if (typeof publishId !== 'string' || !publishId || publishId.length > 256) return result('invalid_id', 400);
      const account = await tiktokUploadToken();
      if (!account) return result('reconnect', 409);
      const record = uploadHistory().find(item => item.publishId === publishId);
      if (record && record.accountId !== account.accountId) return result('wrong_account', 409);
      const response = await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ publish_id: publishId }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      const { data, error } = await response.json();
      if (!response.ok || error?.code !== 'ok' || typeof data?.status !== 'string') return result('status_unavailable', 502);
      const logId = typeof error.log_id === 'string' ? error.log_id : undefined;
      const failReason = typeof data.fail_reason === 'string' ? data.fail_reason : undefined;
      if (record) saveUpload({ ...record, status: data.status, failReason, logId: logId ?? record.logId });
      return Response.json({ status: data.status, failReason, logId }, { headers: privateHeaders });
    } catch {
      return result('status_unavailable', 502);
    }
  }
  if (request.headers.get('content-type') !== 'video/mp4' || !request.body) return result('invalid_video', 415);
  if (Number(request.headers.get('content-length')) > maxTikTokVideoBytes) return result('too_large', 413);

  try {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxTikTokVideoBytes) {
        await reader.cancel();
        return result('too_large', 413);
      }
      chunks.push(value);
    }
    const video = Buffer.concat(chunks, size);
    if (size < 12 || video.toString('ascii', 4, 8) !== 'ftyp') return result('invalid_video', 415);
    const account = await tiktokUploadToken();
    if (!account) return result('reconnect', 409);

    const init = await fetch('https://open.tiktokapis.com/v2/post/publish/inbox/video/init/', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: size, total_chunk_count: 1 },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const { data, error } = await init.json();
    if (error?.code === 'scope_not_authorized' || error?.code === 'access_token_invalid') return result('reconnect', 409);
    if (!init.ok || error?.code !== 'ok' || typeof data?.upload_url !== 'string' ||
        typeof data?.publish_id !== 'string' || !data.publish_id) return result('init_failed', 502);
    const upload = new URL(data.upload_url);
    if (upload.protocol !== 'https:' || upload.username || upload.password ||
        (upload.hostname !== 'tiktokapis.com' && !upload.hostname.endsWith('.tiktokapis.com'))) {
      return result('init_failed', 502);
    }
    let fileName = 'Video MP4';
    try {
      fileName = decodeURIComponent(request.headers.get('x-asko-file-name') ?? '').slice(0, 255) || fileName;
    } catch { /* Keep the default filename for malformed metadata. */ }
    const record = {
      publishId: data.publish_id, fileName, account: account.account, accountId: account.accountId,
      sentAt: new Date().toISOString(), status: 'UPLOAD_UNCONFIRMED',
      logId: typeof error.log_id === 'string' ? error.log_id : undefined,
    };
    saveUpload(record);
    const sent = await fetch(upload, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(size),
        'Content-Range': `bytes 0-${size - 1}/${size}`,
      },
      body: new Uint8Array(video),
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
    });
    if (sent.status === 201) saveUpload({ ...record, status: 'UPLOAD_ACCEPTED' });
    return sent.status === 201
      ? Response.json({ code: 'uploaded', publishId: data.publish_id }, { headers: privateHeaders })
      : result('upload_uncertain', 502);
  } catch {
    return result('upload_uncertain', 502);
  }
}
