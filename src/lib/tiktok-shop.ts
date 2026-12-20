import { createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb } from './accounts';
import { seal, unseal } from './gemini';

// TikTok Shop (Partner Center) for shoppable videos: a video posted with a product anchor ("keranjang kuning").
// This is a separate app and separate tokens from TikTok for Developers (Content Posting), used only when a business
// profile turns the anchor on. Shoppable posts are published publicly by TikTok Shop (no private option).
// Reference: Partner Center docs "Shoppable video Integration Solutions", "Creator authorization guide",
// "Authorization overview" and "Sign your API request" (API versions below).
export const TTS_API = 'https://open-api.tiktokglobalshop.com';
export const TTS_AUTH = 'https://auth.tiktok-shops.com/api/v2/token';
export const TTS_CREATOR_AUTH = 'https://shop.tiktok.com/alliance/creator/auth';
const PATHS = {
  profile: '/affiliate_creator/202508/profiles',
  showcase: '/affiliate_creator/202405/showcases/products',
  upload: '/affiliate_creator/202505/videos/video_files',
  post: '/affiliate_creator/202607/videos',
  status: (id: string) => `/affiliate_creator/202509/videos/${encodeURIComponent(id)}/status`,
};
// The scope that covers profile, showcase, upload, post and status.
export const TTS_POST_SCOPE = 'creator.video.write';

export class TikTokShopError extends Error {
  constructor(public code: string, public detail = '') { super(code); }
}

export function tiktokShopMissing(): string[] {
  const missing: string[] = [];
  if (!process.env.TIKTOK_SHOP_APP_KEY?.trim()) missing.push('TIKTOK_SHOP_APP_KEY');
  if (!process.env.TIKTOK_SHOP_APP_SECRET?.trim()) missing.push('TIKTOK_SHOP_APP_SECRET');
  const redirect = process.env.TIKTOK_SHOP_REDIRECT_URI?.trim();
  if (!redirect) missing.push('TIKTOK_SHOP_REDIRECT_URI');
  else if (!/^https:\/\//.test(redirect)) missing.push('TIKTOK_SHOP_REDIRECT_URI (harus https)');
  return missing;
}
export function tiktokShopConfig() {
  const appKey = process.env.TIKTOK_SHOP_APP_KEY?.trim(), appSecret = process.env.TIKTOK_SHOP_APP_SECRET?.trim();
  const redirectUri = process.env.TIKTOK_SHOP_REDIRECT_URI?.trim();
  if (!appKey || !appSecret || !redirectUri || !/^https:\/\//.test(redirectUri)) return undefined;
  return { appKey, appSecret, redirectUri };
}

// HMAC-SHA256 over: path + sorted {key}{value} query params (without sign and access_token) + body (unless the
// request is multipart), wrapped in the app secret on both sides, keyed with the app secret; hex.
export function signRequest(path: string, query: Record<string, string>, body: string | undefined, secret: string) {
  const params = Object.keys(query).filter(key => key !== 'sign' && key !== 'access_token').sort().map(key => key + query[key]).join('');
  const input = secret + path + params + (body ?? '') + secret;
  return createHmac('sha256', secret).update(input).digest('hex');
}

// ---- storage ----

type Connection = { openId: string; username: string; userType: string; scopes: string[]; accessUntil: number; refreshUntil: number; updatedAt: number };
function table<T>(work: (db: DatabaseSync) => T) {
  return withDb(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS tiktok_shop_connection(open_id TEXT PRIMARY KEY, username TEXT NOT NULL DEFAULT '', user_type TEXT NOT NULL DEFAULT '',
        scopes TEXT NOT NULL DEFAULT '', tokens BLOB NOT NULL, access_until INTEGER NOT NULL, refresh_until INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tiktok_shop_state(state TEXT PRIMARY KEY, created_at INTEGER NOT NULL);`);
    return work(db);
  });
}
const toConnection = (row: Record<string, unknown>): Connection => ({ openId: String(row.open_id), username: String(row.username), userType: String(row.user_type),
  scopes: String(row.scopes).split(',').filter(Boolean), accessUntil: Number(row.access_until), refreshUntil: Number(row.refresh_until), updatedAt: Number(row.updated_at) });

export function listShopConnections(): Connection[] {
  try { return table(db => (db.prepare('SELECT open_id, username, user_type, scopes, access_until, refresh_until, updated_at FROM tiktok_shop_connection ORDER BY updated_at DESC').all() as Record<string, unknown>[]).map(toConnection)); }
  catch { return []; }
}
export function removeShopConnection(openId: string) {
  return table(db => Number(db.prepare('DELETE FROM tiktok_shop_connection WHERE open_id=?').run(openId).changes) > 0);
}

// The creator authorization link, with a single-use state that expires after 15 minutes.
export function shopAuthorizeUrl(now = Date.now()) {
  const config = tiktokShopConfig();
  if (!config) throw new TikTokShopError('not_configured');
  const state = randomBytes(24).toString('base64url');
  table(db => {
    db.prepare('DELETE FROM tiktok_shop_state WHERE created_at<?').run(now - 15 * 60_000);
    db.prepare('INSERT INTO tiktok_shop_state VALUES(?,?)').run(state, now);
  });
  return `${TTS_CREATOR_AUTH}?app_key=${encodeURIComponent(config.appKey)}&state=${encodeURIComponent(state)}`;
}
export function takeShopState(state: string, now = Date.now()) {
  if (!/^[\w-]{20,80}$/.test(state)) return false;
  return table(db => Number(db.prepare('DELETE FROM tiktok_shop_state WHERE state=? AND created_at>=?').run(state, now - 15 * 60_000).changes) === 1);
}

type TokenData = { access_token?: string; access_token_expire_in?: number; refresh_token?: string; refresh_token_expire_in?: number; open_id?: string; user_type?: number; granted_scopes?: string[] };
async function tokenCall(kind: 'get' | 'refresh', params: Record<string, string>) {
  const config = tiktokShopConfig();
  if (!config) throw new TikTokShopError('not_configured');
  const query = new URLSearchParams({ app_key: config.appKey, app_secret: config.appSecret, ...params });
  const response = await fetch(`${TTS_AUTH}/${kind}?${query}`, { redirect: 'error', signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
  const body = await response?.json().catch(() => undefined) as { code?: number; message?: string; data?: TokenData } | undefined;
  const data = body?.data;
  if (!response?.ok || body?.code !== 0 || !data?.access_token || !data.refresh_token || !data.open_id) throw new TikTokShopError('token_failed', body?.message ?? String(response?.status ?? 'network'));
  return data;
}
function store(data: TokenData, profile?: { username?: string; userType?: string }, now = Date.now()) {
  // The expiry fields are Unix timestamps (seconds).
  const accessUntil = Number(data.access_token_expire_in) * 1000 || now + 6 * 86_400_000;
  const refreshUntil = Number(data.refresh_token_expire_in) * 1000 || now + 30 * 86_400_000;
  const tokens = seal(Buffer.from(JSON.stringify({ access: data.access_token, refresh: data.refresh_token })));
  table(db => db.prepare(`INSERT INTO tiktok_shop_connection(open_id, username, user_type, scopes, tokens, access_until, refresh_until, updated_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(open_id) DO UPDATE SET tokens=excluded.tokens, access_until=excluded.access_until, refresh_until=excluded.refresh_until, scopes=excluded.scopes, updated_at=excluded.updated_at,
      username=CASE WHEN excluded.username<>'' THEN excluded.username ELSE username END, user_type=CASE WHEN excluded.user_type<>'' THEN excluded.user_type ELSE user_type END`)
    .run(data.open_id!, profile?.username ?? '', profile?.userType ?? '', (data.granted_scopes ?? []).join(','), tokens, accessUntil, refreshUntil, now));
}

// After the creator approved: exchange the code, then read who they are (username and creator type).
export async function connectShopCreator(code: string) {
  const data = await tokenCall('get', { auth_code: code, grant_type: 'authorized_code' });
  if (data.user_type !== undefined && data.user_type !== 1) throw new TikTokShopError('not_creator');
  store(data);
  const profile = await creatorProfile(data.open_id!).catch(() => undefined);
  if (profile) store(data, profile);
  return { openId: data.open_id!, username: profile?.username ?? '', scopes: data.granted_scopes ?? [] };
}

async function accessToken(openId: string, now = Date.now()) {
  const row = table(db => db.prepare('SELECT tokens, access_until, refresh_until FROM tiktok_shop_connection WHERE open_id=?').get(openId)) as { tokens: Uint8Array; access_until: number; refresh_until: number } | undefined;
  if (!row) throw new TikTokShopError('not_connected');
  const tokens = JSON.parse(unseal(row.tokens).toString('utf8')) as { access: string; refresh: string };
  // Refreshed a day before it runs out (tokens last about 7 days).
  if (row.access_until - now > 86_400_000) return tokens.access;
  if (row.refresh_until <= now) throw new TikTokShopError('reauthorize');
  const data = await tokenCall('refresh', { refresh_token: tokens.refresh, grant_type: 'refresh_token' });
  store({ ...data, open_id: openId });
  return data.access_token!;
}

// ---- API ----

export async function shopApi(openId: string, method: 'GET' | 'POST', path: string, options: { query?: Record<string, string>; json?: unknown; form?: FormData } = {}) {
  const config = tiktokShopConfig();
  if (!config) throw new TikTokShopError('not_configured');
  const token = await accessToken(openId);
  const query: Record<string, string> = { app_key: config.appKey, timestamp: String(Math.floor(Date.now() / 1000)), ...(options.query ?? {}) };
  const body = options.json !== undefined ? JSON.stringify(options.json) : undefined;
  query.sign = signRequest(path, query, options.form ? undefined : body, config.appSecret);
  const headers: Record<string, string> = { 'x-tts-access-token': token };
  if (!options.form) headers['content-type'] = 'application/json';
  const response = await fetch(`${TTS_API}${path}?${new URLSearchParams(query)}`, { method, headers, body: options.form ?? body, redirect: 'error',
    signal: AbortSignal.timeout(options.form ? 180_000 : 30_000) }).catch(() => undefined);
  const value = await response?.json().catch(() => undefined) as { code?: number; message?: string; data?: Record<string, unknown> } | undefined;
  if (!response || value?.code !== 0) throw new TikTokShopError('api_failed', `${path} ${value?.code ?? response?.status ?? 'network'} ${value?.message ?? ''}`.slice(0, 300));
  return value.data ?? {};
}

export async function creatorProfile(openId: string) {
  const data = await shopApi(openId, 'GET', PATHS.profile);
  return { username: typeof data.username === 'string' ? data.username : '', userType: typeof data.user_type === 'string' ? data.user_type : '',
    region: typeof data.selection_region === 'string' ? data.selection_region : '' };
}

export type ShowcaseProduct = { id: string; title: string; image?: string; shop?: string; price?: string };
// Products in the creator's showcase that can be anchored: in stock, approved, visible and added.
export async function showcaseProducts(openId: string, pageToken?: string) {
  const data = await shopApi(openId, 'GET', PATHS.showcase, { query: { page_size: '20', origin: 'SHOWCASE', ...(pageToken ? { page_token: pageToken } : {}) } });
  const items = Array.isArray(data.products) ? data.products as Record<string, unknown>[] : [];
  const usable = items.filter(item => (item.inventory_status ?? 'IN_STOCK') === 'IN_STOCK' && (item.review_status ?? 'APPROVED') === 'APPROVED'
    && item.is_hidden !== true && (item.added_status ?? 'ADDED') === 'ADDED' && typeof item.id === 'string');
  const products: ShowcaseProduct[] = usable.map(item => {
    const images = ((item.addition as { customized_main_images?: { url?: string }[] } | undefined)?.customized_main_images ?? (item.main_images as { url?: string }[] | undefined) ?? []);
    const price = (item.price as { original_price?: { minimum_amount?: string; currency?: string } } | undefined)?.original_price;
    return { id: String(item.id), title: String(item.title ?? item.name ?? item.id).slice(0, 200), image: images[0]?.url,
      shop: (item.shop as { name?: string } | undefined)?.name, price: price?.minimum_amount ? `${price.currency ?? ''} ${price.minimum_amount}`.trim() : undefined };
  });
  return { products, next: typeof data.next_page_token === 'string' && data.next_page_token ? data.next_page_token : undefined };
}

// The anchor text: under 30 characters, no punctuation or emoji (TikTok refuses those).
export function anchorTitle(name: string) {
  const clean = name.normalize('NFKC').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (clean.length <= 29) return clean || 'Lihat produk';
  const cut = clean.slice(0, 29);
  return (cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut).trim();
}

// Upload, then publish with the product anchor. Returns TikTok's video id (and the posting quota, when given).
export async function postShoppableVideo(openId: string, input: { video: Buffer; caption: string; productId: string; productName: string }) {
  if (!/^\d{5,30}$/.test(input.productId)) throw new TikTokShopError('product_id');
  const form = new FormData();
  form.append('data', new Blob([new Uint8Array(input.video)], { type: 'video/mp4' }), 'video.mp4');
  const uploaded = await shopApi(openId, 'POST', PATHS.upload, { form });
  const fileId = (uploaded.video_file as { id?: string } | undefined)?.id;
  if (!fileId) throw new TikTokShopError('upload_failed');
  const posted = await shopApi(openId, 'POST', PATHS.post, { json: {
    video_info: { file_id: fileId, title: input.caption.slice(0, 4000), is_ai_generated: true },
    product_link_info: { product_id: input.productId, title: anchorTitle(input.productName) },
  } });
  const video = posted.video as { id?: string; quota?: string } | undefined;
  if (!video?.id) throw new TikTokShopError('post_failed');
  return { videoId: video.id, quota: video.quota };
}

// SUCCESS, FAIL or PROCESSING.
export async function shoppableVideoStatus(openId: string, videoId: string) {
  const data = await shopApi(openId, 'GET', PATHS.status(videoId));
  return String((data.video as { post_status?: string } | undefined)?.post_status ?? 'PROCESSING');
}
