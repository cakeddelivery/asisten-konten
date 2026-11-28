import { createHash, timingSafeEqual } from 'node:crypto';

export function accessMode() {
  if (!process.env.ASKO_PRIVATE_ORIGIN && !process.env.ASKO_PRIVATE_PASSWORD &&
      !process.env.ASKO_STORAGE_KEY && !process.env.ASKO_DB_PATH) return 'demo';
  const origin = process.env.ASKO_PRIVATE_ORIGIN;
  try {
    const url = new URL(origin ?? '');
    const localDevelopmentOrigin = process.env.NODE_ENV === 'development' && url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
    if ((url.protocol === 'https:' || localDevelopmentOrigin) && url.origin === origin &&
        (process.env.ASKO_PRIVATE_PASSWORD?.length ?? 0) >= 32 &&
        /^[0-9a-f]{64}$/i.test(process.env.ASKO_STORAGE_KEY ?? '') &&
        process.env.ASKO_DB_PATH) return 'private';
  } catch { /* Incomplete configuration stays closed. */ }
  return 'unavailable';
}

export function authorized(header: string | null) {
  const password = process.env.ASKO_PRIVATE_PASSWORD;
  if (!password || !header || header.length > 2048) return false;
  const expected = 'Basic ' + Buffer.from('owner:' + password).toString('base64');
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header), digest(expected));
}

export const privateHeaders = {'Cache-Control':'private, no-store', 'X-Robots-Tag':'noindex'};
export function denied(status: 401 | 503) {
  return new Response(null, {status, headers: status === 401
    ? {...privateHeaders, 'WWW-Authenticate':'Basic realm="AsKO", charset="UTF-8"'}
    : privateHeaders});
}
