import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { browserAccount, browserAccountFresh, isBrowserAccount, listBrowserAccounts } from './browser-tiktok';

export const tiktokCallback = '/api/integrations/tiktok/callback';
export const tiktokConnect = '/api/integrations/tiktok/connect';

export function tiktokConfigurationStatus() {
  const { TIKTOK_CLIENT_KEY: key, TIKTOK_CLIENT_SECRET: secret,
    TIKTOK_REDIRECT_URI: redirect, ASKO_PRIVATE_ORIGIN: origin } = process.env;
  const missing: string[] = [];
  if (!key) missing.push('TIKTOK_CLIENT_KEY');
  if (!secret) missing.push('TIKTOK_CLIENT_SECRET');
  if (!redirect) missing.push('TIKTOK_REDIRECT_URI');
  let redirectIssue: 'redirect_must_be_https'|'redirect_mismatch'|'origin_must_be_https'|undefined;
  let secureOrigin = false;
  try { secureOrigin = new URL(origin ?? '').protocol === 'https:'; } catch { /* reported below */ }
  if (origin && !secureOrigin) redirectIssue = 'origin_must_be_https';
  if (redirect) {
    try {
      const target = new URL(redirect);
      if (target.protocol !== 'https:') redirectIssue = 'redirect_must_be_https';
      else if (!origin || redirect !== origin + tiktokCallback) redirectIssue = 'redirect_mismatch';
    } catch { redirectIssue = 'redirect_must_be_https'; }
  }
  return {configured: missing.length === 0 && !redirectIssue, missing, redirectIssue,
    expectedRedirect: secureOrigin && origin ? origin + tiktokCallback : undefined,
    callbackPath: tiktokCallback};
}

export function tiktokConfig() {
  const status = tiktokConfigurationStatus();
  if (!status.configured) return;
  const { TIKTOK_CLIENT_KEY: key, TIKTOK_CLIENT_SECRET: secret,
    TIKTOK_REDIRECT_URI: redirect, ASKO_PRIVATE_ORIGIN: origin } = process.env;
  if (key && secret && redirect && origin) return {key, secret, redirect, origin};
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
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS tiktok_connection (open_id TEXT PRIMARY KEY, payload BLOB NOT NULL, connected_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tiktok_active (id INTEGER PRIMARY KEY CHECK(id=1), open_id TEXT NOT NULL)`);
    // A database from before multi-account support holds one connection in the old single-row table.
    const legacy = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tiktok_connection'").get() as {name:string}|undefined;
    if (legacy) {
      const columns = (db.prepare('PRAGMA table_info(tiktok_connection)').all() as {name:string}[]).map(c => c.name);
      if (columns.includes('id') && !columns.includes('open_id')) migrateLegacy(db);
    }
    return run(db);
  } finally {
    db.close();
  }
}

function migrateLegacy(db: DatabaseSync) {
  const row = db.prepare('SELECT payload FROM tiktok_connection WHERE id=1').get() as {payload: Uint8Array}|undefined;
  if (row) {
    const value = decrypt(Buffer.from(row.payload)) as z.infer<typeof tokenSchema>;
    db.exec('ALTER TABLE tiktok_connection RENAME TO tiktok_connection_old');
    db.exec('CREATE TABLE tiktok_connection (open_id TEXT PRIMARY KEY, payload BLOB NOT NULL, connected_at INTEGER NOT NULL)');
    db.prepare('INSERT OR REPLACE INTO tiktok_connection VALUES (?,?,?)').run(value.open_id, row.payload, Date.now());
    db.exec('DROP TABLE tiktok_connection_old');
  }
}

// Accounts connected through TikTok's API (OAuth).
function apiAccountIds() {
  try {
    return withDatabase(db => (db.prepare('SELECT open_id FROM tiktok_connection').all() as {open_id:string}[]).map(r => r.open_id));
  } catch { return []; }
}

// Every account Asiko can post to: connected through TikTok's API, or signed in to a connector's Chrome window
// (lib/browser-tiktok: posted by the connector through TikTok Studio).
export function tiktokAccountIds() {
  return [...apiAccountIds(), ...listBrowserAccounts().map(item => item.accountId)];
}

// The first account a connector reports becomes the one worked on, when none is chosen yet (no API account either),
// so the owner never has to press "Sambungkan TikTok" for an account that is already signed in on the VPS.
export function adoptBrowserAccount(accountIds: string[]) {
  if (!accountIds.length) return;
  try {
    withDatabase(db => {
      const active = db.prepare('SELECT open_id FROM tiktok_active WHERE id=1').get() as {open_id:string}|undefined;
      const known = active && (isBrowserAccount(active.open_id) ? !!browserAccount(active.open_id)
        : !!db.prepare('SELECT 1 FROM tiktok_connection WHERE open_id=?').get(active.open_id));
      if (known) return;
      if (!active && db.prepare('SELECT 1 FROM tiktok_connection LIMIT 1').get()) return;
      db.prepare('INSERT INTO tiktok_active VALUES (1,?) ON CONFLICT(id) DO UPDATE SET open_id=excluded.open_id').run(accountIds[0]);
    });
  } catch { /* the account can still be chosen by hand */ }
}

export function activeTikTokAccountId() {
  try {
    return (withDatabase(db => db.prepare('SELECT open_id FROM tiktok_active WHERE id=1').get()) as {open_id:string}|undefined)?.open_id
      ?? tiktokAccountIds()[0];
  } catch { return undefined; }
}

export function setActiveTikTokAccount(openId: string) {
  withDatabase(db => db.prepare('INSERT INTO tiktok_active VALUES (1,?) ON CONFLICT(id) DO UPDATE SET open_id=excluded.open_id').run(openId));
}

function readConnection(openId?: string) {
  const row = withDatabase(db => openId
    ? db.prepare('SELECT payload FROM tiktok_connection WHERE open_id=?').get(openId)
    : db.prepare('SELECT payload FROM tiktok_connection WHERE open_id=?').get(activeTikTokAccountId() ?? ''));
  if (!row) return;
  const payload = Buffer.from(row.payload as Uint8Array);
  const value = decrypt(payload) as z.infer<typeof tokenSchema> & { refreshUntil: number; accessUntil: number; displayName?: string; username?: string };
  return { ...value, payload, openId: value.open_id };
}

function decrypt(payload: Buffer): unknown {
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), payload.subarray(0, 12));
  decipher.setAuthTag(payload.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8'));
}

async function getProfile(token: string, openId: string, profileScope: boolean) {
  try {
    const fields = profileScope ? 'open_id,display_name,username' : 'open_id,display_name';
    const response = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=' + fields, {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return;
    const { data } = await response.json();
    const user = data?.user;
    if (user?.open_id === openId) return {
      displayName: typeof user.display_name === 'string' ? user.display_name.trim().slice(0, 150) || undefined : undefined,
      username: typeof user.username === 'string' && /^@?[\p{L}\p{N}_.]{1,64}$/u.test(user.username)
        ? user.username.replace(/^@/, '') : undefined,
    };
  } catch { /* The connection remains usable without a display name. */ }
}

export async function tiktokAccount() {
  try {
    const active = activeTikTokAccountId();
    if (isBrowserAccount(active)) {
      const account = browserAccount(active);
      return account ? { displayName: account.displayName, username: account.username, canUpload: true, openId: account.accountId } : undefined;
    }
    const connection = readConnection();
    if (!connection) return;
    const scopes = connection.scope?.split(',') ?? [];
    const profile = !connection.username && connection.accessUntil > Date.now()
      && (!connection.displayName || scopes.includes('user.info.profile'))
      ? await getProfile(connection.access_token, connection.open_id, scopes.includes('user.info.profile')) : undefined;
    return {
      displayName: profile?.displayName ?? connection.displayName,
      username: profile?.username ?? connection.username,
      canUpload: scopes.includes('video.upload'),
      openId: connection.open_id,
    };
  } catch { /* The dashboard reports storage errors via tiktokStatus. */ }
}

export function tiktokAccountId() {
  const active = activeTikTokAccountId();
  if (isBrowserAccount(active)) return browserAccount(active)?.accountId;
  try { return readConnection()?.open_id; } catch { return undefined; }
}

export async function listTikTokAccounts() {
  const ids = apiAccountIds();
  const active = activeTikTokAccountId();
  // Accounts signed in to a connector's Chrome window: posted through TikTok Studio by the connector.
  const browser = listBrowserAccounts().map(item => ({ openId: item.accountId, username: item.username as string|undefined, displayName: item.displayName,
    status: browserAccountFresh(item) ? 'connected' as const : 'expired' as const, active: item.accountId === active, canPublish: true, browser: true }));
  const api = await Promise.all(ids.map(async openId => {
    const connection = readConnection(openId);
    if (!connection) return { openId, username: undefined as string|undefined, displayName: undefined as string|undefined,
      status: 'unavailable' as const, active: false, canPublish: false };
    const scopes = connection.scope?.split(',') ?? [];
    const profile = !connection.username && connection.accessUntil > Date.now() && scopes.includes('user.info.profile')
      ? await getProfile(connection.access_token, connection.open_id, true) : undefined;
    return {
      openId, username: profile?.username ?? connection.username, displayName: profile?.displayName ?? connection.displayName,
      status: connection.refreshUntil > Date.now() ? 'connected' as const : 'expired' as const,
      active: openId === active, canPublish: scopes.includes('video.publish'),
    };
  }));
  return [...api, ...browser];
}

export function disconnectTikTok() {
  withDatabase(db => {
    const openId = (db.prepare('SELECT open_id FROM tiktok_active WHERE id=1').get() as {open_id:string}|undefined)?.open_id;
    // An account signed in to a connector's Chrome stays listed (the connector keeps reporting it); it is only no
    // longer the one worked on. Signing out of TikTok in that Chrome window removes it for good.
    if (openId && !isBrowserAccount(openId)) db.prepare('DELETE FROM tiktok_connection WHERE open_id=?').run(openId);
    db.prepare('DELETE FROM tiktok_active WHERE id=1').run();
  });
}

export function tiktokStatus() {
  const active = activeTikTokAccountId();
  if (isBrowserAccount(active)) { const account = browserAccount(active); return !account ? 'disconnected' : browserAccountFresh(account) ? 'connected' : 'expired'; }
  if (!tiktokConfig()) return 'unconfigured';
  try {
    const connection = readConnection();
    if (!connection) return 'disconnected';
    return connection.refreshUntil > Date.now() ? 'connected' : 'expired';
  } catch {
    return 'unavailable';
  }
}

export function tiktokAccountStatus(openId: string) {
  if (isBrowserAccount(openId)) { const account = browserAccount(openId); return !account ? 'disconnected' : browserAccountFresh(account) ? 'connected' : 'expired'; }
  if (!tiktokConfig()) return 'unconfigured';
  try {
    const connection = readConnection(openId);
    if (!connection) return 'disconnected';
    return connection.refreshUntil > Date.now() ? 'connected' : 'expired';
  } catch { return 'unavailable'; }
}

export async function connectTikTok(code: string, config: NonNullable<ReturnType<typeof tiktokConfig>>) {
  const tokens = await exchangeToken({
      client_key: config.key, client_secret: config.secret,
      code, grant_type: 'authorization_code', redirect_uri: config.redirect,
  });
  if (!tokens.scope.split(',').includes('user.info.basic')) throw new Error('Missing TikTok scope');
  const profile = await getProfile(tokens.access_token, tokens.open_id, tokens.scope.split(',').includes('user.info.profile'));
  const payload = encryptConnection(tokens, profile);
  withDatabase(db => {
    db.prepare('INSERT INTO tiktok_connection VALUES (?,?,?) ON CONFLICT(open_id) DO UPDATE SET payload=excluded.payload').run(tokens.open_id, payload, Date.now());
    // A newly connected account becomes the one that is worked on.
    db.prepare('INSERT INTO tiktok_active VALUES (1,?) ON CONFLICT(id) DO UPDATE SET open_id=excluded.open_id').run(tokens.open_id);
  });
}

async function exchangeToken(params: Record<string, string>) {
  const response = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('TikTok token exchange failed');
  return tokenSchema.parse(await response.json());
}

function encryptConnection(tokens: z.infer<typeof tokenSchema>, profile?: {displayName?: string; username?: string}) {
  const now = Date.now();
  return encrypt({ ...tokens, displayName: profile?.displayName, username: profile?.username, accessUntil: now + tokens.expires_in * 1000, refreshUntil: now + tokens.refresh_expires_in * 1000 });
}

function encrypt(value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

type UploadAccount = { token: string; accountId: string; account: string };

let refreshing: Promise<z.infer<typeof tokenSchema> | undefined> | undefined;

export async function tiktokUploadToken(scope: 'video.upload' | 'video.publish' = 'video.upload', openId?: string) {
  const connection = readConnection(openId);
  const config = tiktokConfig();
  if (!config || !connection?.scope?.split(',').includes(scope) || connection.refreshUntil <= Date.now()) return;
  const account = connection.username ? '@' + connection.username : connection.displayName ?? 'Nama akun tidak tersedia';
  const details = (token: string) => ({ token, accountId: connection.open_id, account });
  if (connection.accessUntil > Date.now() + 60_000) return details(connection.access_token);

  refreshing ??= (async () => {
    const tokens = await exchangeToken({
      client_key: config.key, client_secret: config.secret,
      grant_type: 'refresh_token', refresh_token: connection.refresh_token,
    });
    if (tokens.open_id !== connection.open_id) throw new Error('TikTok account changed');
    const payload = encryptConnection(tokens, connection);
    const updated = withDatabase(db => db.prepare('UPDATE tiktok_connection SET payload=? WHERE open_id=? AND payload=?')
      .run(payload, connection.open_id, connection.payload));
    if (updated.changes === 1) return tokens;
  })().finally(() => { refreshing = undefined; });
  const tokens = await refreshing;
  if (tokens?.open_id === connection.open_id && tokens.scope.split(',').includes(scope)) return details(tokens.access_token);
}

export type TikTokUploadRecord = {
  publishId: string;
  fileName: string;
  account: string;
  sentAt: string;
  status: string;
  failReason?: string;
  logId?: string;
};

export function uploadHistory() {
  return withDatabase(db => {
    db.exec('CREATE TABLE IF NOT EXISTS tiktok_upload_history (id TEXT PRIMARY KEY, sent_at TEXT NOT NULL, payload BLOB NOT NULL)');
    return db.prepare('SELECT payload FROM tiktok_upload_history ORDER BY sent_at DESC, rowid DESC').all()
      .map(row => decrypt(Buffer.from(row.payload as Uint8Array)) as TikTokUploadRecord & { accountId: string });
  });
}

export function saveUpload(record: TikTokUploadRecord & { accountId: string }) {
  withDatabase(db => {
    db.exec('CREATE TABLE IF NOT EXISTS tiktok_upload_history (id TEXT PRIMARY KEY, sent_at TEXT NOT NULL, payload BLOB NOT NULL)');
    db.prepare('INSERT INTO tiktok_upload_history VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
      .run(record.publishId, record.sentAt, encrypt(record));
  });
}
