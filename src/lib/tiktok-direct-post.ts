import { tiktokUploadToken } from './tiktok';
import { maxTikTokVideoBytes } from './tiktok-video';

const base = 'https://open.tiktokapis.com/v2/post/publish/';
export class DirectPostError extends Error {
  readonly code: string;
  readonly logId: string | null;
  constructor(fallback: string, detail?: {code?: unknown; log_id?: unknown}) {
    super(fallback);
    this.code = typeof detail?.code === 'string' && /^[a-z0-9_]{1,100}$/i.test(detail.code) && detail.code !== 'ok' ? detail.code : fallback;
    this.logId = typeof detail?.log_id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(detail.log_id) ? detail.log_id : null;
  }
}

export async function directPostCreator(openId?: string) {
  if (process.env.TIKTOK_DIRECT_POST !== 'true') throw new Error('direct_post_disabled');
  const account = await tiktokUploadToken('video.publish', openId);
  if (!account) throw new Error('publish_scope_required');
  const response = await fetch(base + 'creator_info/query/', {
    method: 'POST',
    headers: {Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json; charset=UTF-8'},
    body: '{}', redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  const {data, error} = await response.json();
  if (!response.ok || error?.code !== 'ok' || !Array.isArray(data?.privacy_level_options) ||
      !Number.isFinite(data.max_video_post_duration_sec)) throw new DirectPostError('creator_info_unavailable', error);
  return {
    account, username: data.creator_username, nickname: data.creator_nickname,
    allowPrivate: data.privacy_level_options.includes('SELF_ONLY'),
    maxDuration: data.max_video_post_duration_sec,
  };
}

export async function initializePrivatePost(input: {
  accountId: string; caption: string; videoBytes: number; durationSeconds: number; openId?: string;
}) {
  if (!Number.isInteger(input.videoBytes) || input.videoBytes < 12 || input.videoBytes > maxTikTokVideoBytes ||
      !Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0 || input.caption.length > 2200) {
    throw new Error('invalid_video_metadata');
  }
  const creator = await directPostCreator(input.openId);
  if (creator.account.accountId !== input.accountId) throw new Error('account_changed');
  if (!creator.allowPrivate || input.durationSeconds > creator.maxDuration) throw new Error('creator_options_changed');
  const response = await fetch(base + 'video/init/', {
    method: 'POST',
    headers: {Authorization: 'Bearer ' + creator.account.token, 'Content-Type': 'application/json; charset=UTF-8'},
    body: JSON.stringify({
      post_info: {
        title: input.caption, privacy_level: 'SELF_ONLY',
        disable_duet: true, disable_stitch: true, disable_comment: true, is_aigc: true,
      },
      source_info: {source: 'FILE_UPLOAD', video_size: input.videoBytes, chunk_size: input.videoBytes, total_chunk_count: 1},
    }),
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  const {data, error} = await response.json();
  if (!response.ok || error?.code !== 'ok' || typeof data?.publish_id !== 'string' || !data.publish_id ||
      typeof data.upload_url !== 'string') throw new DirectPostError('direct_post_init_failed', error);
  const upload = new URL(data.upload_url);
  if (upload.protocol !== 'https:' || upload.username || upload.password || upload.port ||
      (upload.hostname !== 'tiktokapis.com' && !upload.hostname.endsWith('.tiktokapis.com'))) {
    throw new Error('invalid_upload_url');
  }
  return {publishId: data.publish_id, uploadUrl: upload.href};
}
