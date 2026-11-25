import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

export const tiktokCallback = '/api/integrations/tiktok/callback';
export const tiktokConnect = '/api/integrations/tiktok/connect';

export function tiktokConfig() {
  const { TIKTOK_CLIENT_KEY: key, TIKTOK_CLIENT_SECRET: secret,
    TIKTOK_REDIRECT_URI: redirect, ASKO_PRIVATE_ORIGIN: origin } = process.env;
  if (key && secret && origin && redirect === origin + tiktokCallback) {
    return { key, secret, redirect, origin };
  }
}

const tokenSchema = z.object({
  open_id: z.string().min(1),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  refresh_expires_in: z.number().int().positive(),
  scope: z.string(),
});

function withDatabase<T>(run: (db: DatabaseSync) => T): T {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) throw new Error('Absolute database path required');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS tiktok_connection (id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)');
    return run(db);
  } finally {
    db.close();
  }
}

function readConnection() {
  const row = withDatabase(db => db.prepare('SELECT payload FROM tiktok_connection WHERE id=1').get());
  if (!row) return;
  const payload = Buffer.from(row.payload as Uint8Array);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), payload.subarray(0, 12));
  decipher.setAuthTag(payload.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8')) as {
    refreshUntil: number; accessUntil: number; access_token: string; open_id: string; displayName?: string;
  };
}

async function getDisplayName(token: string, openId: string) {
  try {
    const response = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name', {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return;
    const { data } = await response.json();
    const user = data?.user;
    if (user?.open_id === openId && typeof user.display_name === 'string') return user.display_name.trim().slice(0, 150) || undefined;
  } catch { /* The connection remains usable without a display name. */ }
}

export async function tiktokDisplayName() {
  try {
    const connection = readConnection();
    if (!connection) return;
    if (connection.displayName) return connection.displayName;
    if (connection.accessUntil > Date.now()) return getDisplayName(connection.access_token, connection.open_id);
  } catch { /* The dashboard reports storage errors via tiktokStatus. */ }
}

export function disconnectTikTok() {
  withDatabase(db => db.prepare('DELETE FROM tiktok_connection WHERE id=1').run());
}

export function tiktokStatus() {
  if (!tiktokConfig()) return 'unconfigured';
  try {
    const connection = readConnection();
    if (!connection) return 'disconnected';
    return connection.refreshUntil > Date.now() ? 'connected' : 'expired';
  } catch {
    return 'unavailable';
  }
}

export async function connectTikTok(code: string, config: NonNullable<ReturnType<typeof tiktokConfig>>) {
  const response = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: config.key, client_secret: config.secret,
      code, grant_type: 'authorization_code', redirect_uri: config.redirect,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('TikTok token exchange failed');
  const tokens = tokenSchema.parse(await response.json());
  if (!tokens.scope.split(',').includes('user.info.basic')) throw new Error('Missing TikTok scope');
  const now = Date.now();
  const displayName = await getDisplayName(tokens.access_token, tokens.open_id);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({
    ...tokens,
    displayName,
    accessUntil: now + tokens.expires_in * 1000,
    refreshUntil: now + tokens.refresh_expires_in * 1000,
  }), 'utf8'), cipher.final()]);
  const payload = Buffer.concat([iv, cipher.getAuthTag(), body]);
  withDatabase(db => db.prepare('INSERT INTO tiktok_connection VALUES (1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(payload));
}
