import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb, type Account } from './accounts';
import { GeminiError, defaultModels, generateImage, generateText, listModels as listKeyModels, validKeyShape, validModelId, type GeminiModel, type GeminiRoute } from './gemini-core';
import { relayAvailable, relayFetch } from './gemini-relay';

// Gemini with each account's OWN API key (from Google AI Studio). Asiko never pays for or shares a key: the
// limits and any bill follow the Google account the key belongs to. Keys are stored encrypted.
// Mode "server": the server calls Gemini. Mode "browser": Google refuses the server's location (the VPS region is
// not supported), so the dashboard calls Gemini from the person's own browser with the same key and prompts.
export { GeminiError, geminiMessages, defaultModels, parseJsonLoose, validKeyShape } from './gemini-core';
export type { GeminiModel, GeminiErrorCode } from './gemini-core';

// A relay address set on the server wins; else a connector machine that offers to carry Gemini calls (the VPS or PC
// in Indonesia, whose location Google accepts); else Google directly.
const base = (): GeminiRoute | undefined => process.env.ASIKO_GEMINI_BASE || (relayAvailable() ? { fetch: relayFetch } : undefined);
export const listModels = (key: string) => listKeyModels(key, base());

// Super admins (and the owner sign-in) share one space: the production side. Everyone else has their own.
export const ADMIN_SPACE = 'admin';
export const spaceOf = (account: Pick<Account, 'id' | 'role'>) => account.role === 'super_admin' ? ADMIN_SPACE : account.id;

function key32() { return Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'); }
export function seal(bytes: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key32(), iv);
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
export function unseal(payload: Uint8Array) {
  const bytes = Buffer.from(payload);
  const decipher = createDecipheriv('aes-256-gcm', key32(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

function table<T>(work: (db: DatabaseSync) => T) {
  return withDb(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS ai_key(space TEXT PRIMARY KEY, payload BLOB NOT NULL, hint TEXT NOT NULL,
      text_model TEXT NOT NULL, image_model TEXT NOT NULL DEFAULT '', connected_at INTEGER NOT NULL)`);
    try { db.exec("ALTER TABLE ai_key ADD COLUMN mode TEXT NOT NULL DEFAULT 'server'"); } catch { /* already there */ }
    return work(db);
  });
}

export type GeminiMode = 'server' | 'browser';
export type GeminiStatus = { connected: false } | { connected: true; hint: string; textModel: string; imageModel: string; connectedAt: number; mode: GeminiMode };

// Connects a key. Normally the server checks it with Google first. When Google refuses the server's location, the
// browser has already checked the key itself and sends the models it found; the key is then used from the browser.
export async function connectGemini(space: string, rawKey: string, options: { browser?: { textModel: string; imageModel: string } } = {}, now = Date.now()) {
  const key = rawKey.trim();
  if (!validKeyShape(key)) throw new GeminiError('key_format');
  let chosen: { text: string; image: string }, mode: GeminiMode = 'server';
  if (options.browser) {
    if (!validModelId(options.browser.textModel) || (options.browser.imageModel && !validModelId(options.browser.imageModel))) throw new GeminiError('model_missing');
    chosen = { text: options.browser.textModel, image: options.browser.imageModel }; mode = 'browser';
  } else {
    const models = await listModels(key);
    if (!models.text.length) throw new GeminiError('model_missing');
    chosen = defaultModels(models);
  }
  table(db => db.prepare(`INSERT INTO ai_key(space, payload, hint, text_model, image_model, connected_at, mode) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(space) DO UPDATE SET payload=excluded.payload, hint=excluded.hint, text_model=excluded.text_model,
    image_model=excluded.image_model, connected_at=excluded.connected_at, mode=excluded.mode`).run(space, seal(Buffer.from(key)), key.slice(-4), chosen.text, chosen.image, now, mode));
  return geminiStatus(space);
}

function stored(space: string) {
  const row = table(db => db.prepare('SELECT payload, hint, text_model, image_model, connected_at, mode FROM ai_key WHERE space=?').get(space)) as
    { payload: Uint8Array; hint: string; text_model: string; image_model: string; connected_at: number; mode: string } | undefined;
  if (!row) return;
  return { key: unseal(row.payload).toString('utf8'), hint: row.hint, textModel: row.text_model, imageModel: row.image_model, connectedAt: Number(row.connected_at),
    mode: (row.mode === 'browser' ? 'browser' : 'server') as GeminiMode };
}
export function geminiStatus(space: string): GeminiStatus {
  const row = stored(space);
  return row ? { connected: true, hint: row.hint, textModel: row.textModel, imageModel: row.imageModel, connectedAt: row.connectedAt, mode: row.mode } : { connected: false };
}
export const geminiConnected = (space: string) => geminiStatus(space).connected;
export async function geminiModels(space: string) {
  const row = stored(space);
  if (!row) throw new GeminiError('not_connected');
  return listModels(row.key);
}
export function setGeminiModels(space: string, models: { textModel?: string; imageModel?: string }) {
  if (models.textModel !== undefined && !validModelId(models.textModel)) return false;
  if (models.imageModel !== undefined && models.imageModel !== '' && !validModelId(models.imageModel)) return false;
  return table(db => {
    const current = db.prepare('SELECT text_model, image_model FROM ai_key WHERE space=?').get(space) as { text_model: string; image_model: string } | undefined;
    if (!current) return false;
    db.prepare('UPDATE ai_key SET text_model=?, image_model=? WHERE space=?').run(models.textModel ?? current.text_model, models.imageModel ?? current.image_model, space);
    return true;
  });
}
// The key itself, for the account's own browser when Gemini is called from there.
export function geminiKeyFor(space: string) { return stored(space)?.key; }
export const browserMode = (space: string) => stored(space)?.mode === 'browser';
export function setGeminiMode(space: string, mode: GeminiMode) { table(db => db.prepare('UPDATE ai_key SET mode=? WHERE space=?').run(mode, space)); }
// Browser mode is a fallback, not a verdict for ever: the server may reach Gemini again (Google updated where the
// server's address is, or ASIKO_GEMINI_BASE now points at a relay in a supported region). One tiny request decides;
// when it goes through, the account is back on the server, where Autopilot can write without a browser open.
// Returns 'server' when it worked, else the error code ('location' when Google still refuses the server's location).
export async function tryServerMode(space: string) {
  const row = stored(space);
  if (!row) return 'not_connected' as const;
  try {
    await generateText(row.key, row.textModel, { prompt: 'Jawab satu kata: ok', temperature: 0 }, base());
    setGeminiMode(space, 'server');
    return 'server' as const;
  } catch (error) { return error instanceof GeminiError ? error.code : 'unavailable' as const; }
}
export function disconnectGemini(space: string) {
  table(db => db.prepare('DELETE FROM ai_key WHERE space=?').run(space));
}

export type TextRequest = { system?: string; prompt: string; json?: boolean; search?: boolean; images?: { mimeType: string; data: Buffer }[]; temperature?: number };

// Writing (and reading photos) with the account's chosen model, from the server. A refusal of the server's location
// switches the account to browser mode, so the dashboard makes the call itself next time.
export async function geminiText(space: string, request: TextRequest) {
  const row = stored(space);
  if (!row) throw new GeminiError('not_connected');
  try {
    return await generateText(row.key, row.textModel, { ...request, images: request.images?.map(image => ({ mimeType: image.mimeType, base64: image.data.toString('base64') })) }, base());
  } catch (error) { if (error instanceof GeminiError && error.code === 'location') setGeminiMode(space, 'browser'); throw error; }
}
export async function geminiImage(space: string, request: { prompt: string; aspectRatio?: string; images?: { mimeType: string; data: Buffer }[] }) {
  const row = stored(space);
  if (!row) throw new GeminiError('not_connected');
  try {
    const picture = await generateImage(row.key, row.imageModel, { ...request, images: request.images?.map(image => ({ mimeType: image.mimeType, base64: image.data.toString('base64') })) }, base());
    return { mimeType: picture.mimeType, data: Buffer.from(picture.base64, 'base64'), model: picture.model };
  } catch (error) { if (error instanceof GeminiError && error.code === 'location') setGeminiMode(space, 'browser'); throw error; }
}
