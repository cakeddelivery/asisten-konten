import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb, type Account } from './accounts';

// Gemini with each account's OWN API key (from Google AI Studio). Asiko never pays for or shares a key: the
// limits and any bill follow the Google account the key belongs to. Once a key is connected, the AI team (ideas,
// script, caption, video direction, characters) works with the model the account picked. Keys are stored
// encrypted and never sent back to the browser.

const base = () => (process.env.ASIKO_GEMINI_BASE ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');

// Super admins (and the owner sign-in) share one space: the production side. Everyone else has their own.
export const ADMIN_SPACE = 'admin';
export const spaceOf = (account: Pick<Account, 'id' | 'role'>) => account.role === 'super_admin' ? ADMIN_SPACE : account.id;

export type GeminiErrorCode = 'not_connected' | 'key_format' | 'invalid_key' | 'api_disabled' | 'key_restricted' | 'location' | 'quota' | 'model_missing' | 'blocked' | 'empty' | 'unavailable';
export class GeminiError extends Error {
  constructor(public code: GeminiErrorCode, public detail = '') { super(code); }
}
export const geminiMessages: Record<GeminiErrorCode, string> = {
  not_connected: 'Gemini belum tersambung. Masukkan API key di Akun & koneksi.',
  key_format: 'Itu bukan API key yang utuh. Salin ulang key dari Google AI Studio (tombol salin di samping key), tanpa spasi atau baris baru.',
  invalid_key: 'Google menyatakan API key ini tidak valid. Buat key baru di Google AI Studio, lalu tempel lagi.',
  api_disabled: 'Gemini API belum aktif di project Google Cloud pemilik key ini. Buat key dari Google AI Studio (aistudio.google.com/apikey), atau aktifkan "Generative Language API" di project itu.',
  key_restricted: 'Key ini dibatasi sehingga tidak boleh memanggil Gemini API. Di Google Cloud → Credentials, ubah pembatasan API key agar mengizinkan "Generative Language API", atau buat key baru di Google AI Studio.',
  location: 'Google menolak karena lokasi server Asiko tidak didukung Gemini API. Pindahkan server ke wilayah yang didukung atau hubungi admin Asiko.',
  quota: 'Batas pemakaian Gemini di akun Google Anda sedang habis. Coba lagi nanti atau pilih model lain.',
  model_missing: 'Model yang dipilih tidak tersedia untuk key ini. Pilih model lain di Akun & koneksi.',
  blocked: 'Gemini menolak permintaan ini karena aturan keamanannya. Ubah kata-katanya lalu coba lagi.',
  empty: 'Gemini tidak memberi jawaban. Coba lagi.',
  unavailable: 'Gemini sedang tidak bisa dihubungi. Coba lagi sebentar lagi.',
};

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
    return work(db);
  });
}

export type GeminiModel = { id: string; label: string };
export type GeminiStatus = { connected: false } | { connected: true; hint: string; textModel: string; imageModel: string; connectedAt: number };

// Any printable key without spaces: Google's key formats change, so Google itself decides whether a key is valid.
export const validKeyShape = (value: string) => /^[\x21-\x7e]{20,200}$/.test(value);
const validModelId = (value: string) => /^[a-z0-9][a-z0-9.\-]{2,80}$/.test(value);

async function call(key: string, path: string, init: { method?: string; body?: unknown; timeout?: number } = {}) {
  let response: Response;
  try {
    response = await fetch(base() + path, {
      method: init.method ?? 'GET', redirect: 'error', signal: AbortSignal.timeout(init.timeout ?? 60_000),
      headers: { 'x-goog-api-key': key, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
  } catch { throw new GeminiError('unavailable'); }
  const data = await response.json().catch(() => undefined) as { error?: { message?: string; status?: string } } | undefined;
  if (response.ok) return data as Record<string, unknown>;
  const message = data?.error?.message ?? '';
  const status = data?.error?.status ?? '';
  // Google says why in error.details[].reason; that decides what the person has to fix.
  const reasons = JSON.stringify((data?.error as { details?: unknown } | undefined)?.details ?? []);
  if (response.status === 429 || status === 'RESOURCE_EXHAUSTED') throw new GeminiError('quota', message);
  if (/SERVICE_DISABLED|has not been used in project|is disabled/i.test(reasons + message)) throw new GeminiError('api_disabled', message);
  if (/API_KEY_SERVICE_BLOCKED|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|are blocked/i.test(reasons + message)) throw new GeminiError('key_restricted', message);
  if (/location is not supported/i.test(message) || (status === 'FAILED_PRECONDITION' && /location|region|country/i.test(message))) throw new GeminiError('location', message);
  if (/API_KEY_INVALID|api key not valid|api key expired/i.test(reasons + message) || response.status === 401) throw new GeminiError('invalid_key', message);
  if (response.status === 403) throw new GeminiError('key_restricted', message);
  if (response.status === 404) throw new GeminiError('model_missing', message);
  throw new GeminiError(response.status >= 500 ? 'unavailable' : 'blocked', message);
}

const versionOf = (id: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);
const tierOf = (id: string) => /pro/.test(id) ? 3 : /flash-lite/.test(id) ? 1 : /flash/.test(id) ? 2 : 0;
const byStrength = (a: GeminiModel, b: GeminiModel) => versionOf(b.id) - versionOf(a.id) || tierOf(b.id) - tierOf(a.id)
  || Number(/preview|exp/.test(a.id)) - Number(/preview|exp/.test(b.id)) || a.id.localeCompare(b.id);

// The models this key may use, strongest first, split into writing models and image models.
export async function listModels(key: string) {
  const data = await call(key, '/models?pageSize=1000', { timeout: 20_000 });
  const models = (Array.isArray(data.models) ? data.models : []) as { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[];
  const usable = models.flatMap(model => {
    const id = String(model.name ?? '').replace(/^models\//, '');
    if (!/^gemini-/.test(id) || !model.supportedGenerationMethods?.includes('generateContent') || !validModelId(id)) return [];
    if (/(tts|embedding|audio|live|robotics|computer-use|aqa|learnlm)/.test(id)) return [];
    return [{ id, label: model.displayName?.trim() || id }];
  });
  const image = usable.filter(model => /image/.test(model.id)).sort(byStrength);
  const text = usable.filter(model => !/image/.test(model.id)).sort(byStrength);
  return { text, image };
}
// A free key answers reliably on Flash, so that is the starting model; the account can pick a stronger one.
export function defaultModels(models: { text: GeminiModel[]; image: GeminiModel[] }) {
  const text = models.text.find(model => /flash/.test(model.id) && !/lite|preview|exp/.test(model.id)) ?? models.text.find(model => /flash/.test(model.id)) ?? models.text[0];
  const image = models.image.find(model => /flash/.test(model.id)) ?? models.image[0];
  return { text: text?.id ?? '', image: image?.id ?? '' };
}

export async function connectGemini(space: string, rawKey: string, now = Date.now()) {
  const key = rawKey.trim();
  if (!validKeyShape(key)) throw new GeminiError('key_format');
  const models = await listModels(key);
  if (!models.text.length) throw new GeminiError('model_missing');
  const chosen = defaultModels(models);
  table(db => db.prepare(`INSERT INTO ai_key(space, payload, hint, text_model, image_model, connected_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(space) DO UPDATE SET payload=excluded.payload, hint=excluded.hint, text_model=excluded.text_model,
    image_model=excluded.image_model, connected_at=excluded.connected_at`).run(space, seal(Buffer.from(key)), key.slice(-4), chosen.text, chosen.image, now));
  return geminiStatus(space);
}

function stored(space: string) {
  const row = table(db => db.prepare('SELECT payload, hint, text_model, image_model, connected_at FROM ai_key WHERE space=?').get(space)) as
    { payload: Uint8Array; hint: string; text_model: string; image_model: string; connected_at: number } | undefined;
  if (!row) return;
  return { key: unseal(row.payload).toString('utf8'), hint: row.hint, textModel: row.text_model, imageModel: row.image_model, connectedAt: Number(row.connected_at) };
}
export function geminiStatus(space: string): GeminiStatus {
  const row = stored(space);
  return row ? { connected: true, hint: row.hint, textModel: row.textModel, imageModel: row.imageModel, connectedAt: row.connectedAt } : { connected: false };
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
export function disconnectGemini(space: string) {
  table(db => db.prepare('DELETE FROM ai_key WHERE space=?').run(space));
}

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };
type Candidate = { content?: { parts?: { text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }[] }; finishReason?: string;
  groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] } };

function firstCandidate(data: Record<string, unknown>) {
  const feedback = data.promptFeedback as { blockReason?: string } | undefined;
  if (feedback?.blockReason) throw new GeminiError('blocked', feedback.blockReason);
  const candidate = (data.candidates as Candidate[] | undefined)?.[0];
  if (!candidate) throw new GeminiError('empty');
  if (candidate.finishReason && /SAFETY|PROHIBITED|BLOCKLIST|RECITATION|IMAGE_SAFETY/.test(candidate.finishReason)) throw new GeminiError('blocked', candidate.finishReason);
  return candidate;
}

export type TextRequest = { system?: string; prompt: string; json?: boolean; search?: boolean; images?: { mimeType: string; data: Buffer }[]; temperature?: number };
export type TextAnswer = { text: string; sources: { title: string; url: string }[]; model: string };

// Writing (and reading photos) with the account's chosen model. `search` lets Gemini look things up on Google,
// so ideas about what is trending come from the web instead of being made up; the pages it used are returned.
export async function geminiText(space: string, request: TextRequest): Promise<TextAnswer> {
  const row = stored(space);
  if (!row) throw new GeminiError('not_connected');
  const parts: Part[] = [...(request.images ?? []).map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data.toString('base64') } })), { text: request.prompt }];
  const data = await call(row.key, `/models/${row.textModel}:generateContent`, { method: 'POST', timeout: request.search ? 90_000 : 60_000, body: {
    ...(request.system ? { systemInstruction: { parts: [{ text: request.system }] } } : {}),
    contents: [{ role: 'user', parts }],
    ...(request.search ? { tools: [{ google_search: {} }] } : {}),
    // Search and a forced JSON reply cannot be combined on every model, so search answers are parsed from text.
    generationConfig: { temperature: request.temperature ?? 0.8, ...(request.json && !request.search ? { responseMimeType: 'application/json' } : {}) },
  } });
  const candidate = firstCandidate(data);
  const text = (candidate.content?.parts ?? []).filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join('').trim();
  if (!text) throw new GeminiError('empty');
  const seen = new Set<string>();
  const sources = (candidate.groundingMetadata?.groundingChunks ?? []).flatMap(chunk => {
    const url = chunk.web?.uri ?? '';
    if (!/^https:\/\//.test(url) || seen.has(url)) return [];
    seen.add(url);
    return [{ title: (chunk.web?.title ?? url).slice(0, 120), url }];
  }).slice(0, 8);
  return { text, sources, model: row.textModel };
}

// Pictures with the account's chosen image model ("Nano Banana" family). Returns the first image Gemini made.
export async function geminiImage(space: string, request: { prompt: string; aspectRatio?: string; images?: { mimeType: string; data: Buffer }[] }) {
  const row = stored(space);
  if (!row) throw new GeminiError('not_connected');
  if (!row.imageModel) throw new GeminiError('model_missing');
  const parts: Part[] = [...(request.images ?? []).map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data.toString('base64') } })), { text: request.prompt }];
  const data = await call(row.key, `/models/${row.imageModel}:generateContent`, { method: 'POST', timeout: 150_000, body: {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: request.aspectRatio ?? '1:1' } },
  } });
  const candidate = firstCandidate(data);
  for (const part of candidate.content?.parts ?? []) {
    const inline = part.inlineData ?? (part.inline_data ? { mimeType: part.inline_data.mime_type, data: part.inline_data.data } : undefined);
    if (inline?.data && /^image\/(png|jpeg|webp)$/.test(inline.mimeType ?? '')) return { mimeType: inline.mimeType!, data: Buffer.from(inline.data, 'base64'), model: row.imageModel };
  }
  throw new GeminiError('empty');
}

// Reads a JSON object out of a model answer, also when it is wrapped in a ```json fence or surrounded by words.
export function parseJsonLoose<T = unknown>(text: string): T | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1] ?? text;
  const start = fenced.search(/[[{]/);
  const end = Math.max(fenced.lastIndexOf('}'), fenced.lastIndexOf(']'));
  if (start < 0 || end <= start) return undefined;
  try { return JSON.parse(fenced.slice(start, end + 1)) as T; } catch { return undefined; }
}
