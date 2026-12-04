// Gemini API calls that run the same on the server and in the browser. Asiko calls Gemini from the server when
// the server's location is supported; where Google refuses the server's location, the dashboard makes the same
// calls from the person's own browser (in Indonesia), with the same key and the same prompts.

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export type GeminiErrorCode = 'not_connected' | 'key_format' | 'invalid_key' | 'api_disabled' | 'key_restricted' | 'location' | 'quota' | 'image_paid' | 'model_missing' | 'blocked' | 'empty' | 'unavailable';
export class GeminiError extends Error {
  constructor(public code: GeminiErrorCode, public detail = '') { super(code); }
}
export const geminiMessages: Record<GeminiErrorCode, string> = {
  not_connected: 'Gemini belum tersambung. Masukkan API key di Akun & koneksi.',
  key_format: 'Itu bukan API key yang utuh. Salin ulang key dari Google AI Studio (tombol salin di samping key), tanpa spasi atau baris baru.',
  invalid_key: 'Google menyatakan API key ini tidak valid. Buat key baru di Google AI Studio, lalu tempel lagi.',
  api_disabled: 'Gemini API belum aktif di project Google Cloud pemilik key ini. Buat key dari Google AI Studio (aistudio.google.com/apikey), atau aktifkan "Generative Language API" di project itu.',
  key_restricted: 'Key ini dibatasi sehingga tidak boleh memanggil Gemini API. Di Google Cloud → Credentials, ubah pembatasan API key agar mengizinkan "Generative Language API", atau buat key baru di Google AI Studio.',
  location: 'Google menolak lokasi jaringan Anda untuk Gemini API. Matikan VPN bila ada, lalu coba lagi.',
  quota: 'Batas pemakaian Gemini di akun Google Anda sedang habis. Coba lagi nanti atau pilih model lain.',
  image_paid: 'Model gambar Gemini (Nano Banana) tidak termasuk kuota gratis Gemini API. Aktifkan billing untuk project key ini di Google AI Studio → Billing, lalu coba lagi. Tanpa billing, pakai "Upload dari galeri": Gemini tetap bisa membaca ciri-ciri dari foto dengan key gratis.',
  model_missing: 'Model yang dipilih tidak tersedia untuk key ini. Pilih model lain di Akun & koneksi.',
  blocked: 'Gemini menolak permintaan ini karena aturan keamanannya. Ubah kata-katanya lalu coba lagi.',
  empty: 'Gemini tidak memberi jawaban. Coba lagi.',
  unavailable: 'Gemini sedang tidak bisa dihubungi. Coba lagi sebentar lagi.',
};

// Any printable key without spaces: Google's key formats change, so Google itself decides whether a key is valid.
export const validKeyShape = (value: string) => /^[\x21-\x7e]{20,200}$/.test(value);
export const validModelId = (value: string) => /^[a-z0-9][a-z0-9.\-]{2,80}$/.test(value);

// Where a call goes: Google directly, another address (a relay, ASIKO_GEMINI_BASE), or another way of sending it
// (`fetch`: through a connector machine in a supported region, see gemini-relay.ts).
export type GeminiRoute = string | { base?: string; fetch?: typeof fetch };
export async function geminiCall(key: string, path: string, init: { method?: string; body?: unknown; timeout?: number; base?: GeminiRoute } = {}) {
  let response: Response;
  const route = typeof init.base === 'object' ? init.base : { base: init.base };
  try {
    response = await (route.fetch ?? fetch)((route.base ?? GEMINI_BASE).replace(/\/$/, '') + path, {
      method: init.method ?? 'GET', redirect: 'error', signal: AbortSignal.timeout(init.timeout ?? 60_000),
      headers: { 'x-goog-api-key': key, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
  } catch { throw new GeminiError('unavailable'); }
  const data = await response.json().catch(() => undefined) as { error?: { message?: string; status?: string; details?: unknown } } | undefined;
  if (response.ok) return data as Record<string, unknown>;
  const message = data?.error?.message ?? '';
  const status = data?.error?.status ?? '';
  // Google says why in error.details[].reason; that decides what the person has to fix.
  const reasons = JSON.stringify(data?.error?.details ?? []);
  if (response.status === 429 || status === 'RESOURCE_EXHAUSTED') throw new GeminiError('quota', message);
  if (/SERVICE_DISABLED|has not been used in project|is disabled/i.test(reasons + message)) throw new GeminiError('api_disabled', message);
  if (/API_KEY_SERVICE_BLOCKED|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|are blocked/i.test(reasons + message)) throw new GeminiError('key_restricted', message);
  if (/location is not supported/i.test(message) || (status === 'FAILED_PRECONDITION' && /location|region|country/i.test(message))) throw new GeminiError('location', message);
  if (/API_KEY_INVALID|api key not valid|api key expired/i.test(reasons + message) || response.status === 401) throw new GeminiError('invalid_key', message);
  if (response.status === 403) throw new GeminiError('key_restricted', message);
  if (response.status === 404) throw new GeminiError('model_missing', message);
  throw new GeminiError(response.status >= 500 ? 'unavailable' : 'blocked', message);
}

export type GeminiModel = { id: string; label: string };
const versionOf = (id: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);
const tierOf = (id: string) => /pro/.test(id) ? 3 : /flash-lite/.test(id) ? 1 : /flash/.test(id) ? 2 : 0;
const byStrength = (a: GeminiModel, b: GeminiModel) => versionOf(b.id) - versionOf(a.id) || tierOf(b.id) - tierOf(a.id)
  || Number(/preview|exp/.test(a.id)) - Number(/preview|exp/.test(b.id)) || a.id.localeCompare(b.id);

// The models this key may use, strongest first, split into writing models and image models.
export async function listModels(key: string, base?: GeminiRoute) {
  const data = await geminiCall(key, '/models?pageSize=1000', { timeout: 20_000, base });
  const models = (Array.isArray(data.models) ? data.models : []) as { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[];
  const usable = models.flatMap(model => {
    const id = String(model.name ?? '').replace(/^models\//, '');
    if (!/^gemini-/.test(id) || !model.supportedGenerationMethods?.includes('generateContent') || !validModelId(id)) return [];
    if (/(tts|embedding|audio|live|robotics|computer-use|aqa|learnlm)/.test(id)) return [];
    return [{ id, label: model.displayName?.trim() || id }];
  });
  return { text: usable.filter(model => !/image/.test(model.id)).sort(byStrength), image: usable.filter(model => /image/.test(model.id)).sort(byStrength) };
}
// A free key answers reliably on Flash, so that is the starting model; the account can pick a stronger one.
export function defaultModels(models: { text: GeminiModel[]; image: GeminiModel[] }) {
  const text = models.text.find(model => /flash/.test(model.id) && !/lite|preview|exp/.test(model.id)) ?? models.text.find(model => /flash/.test(model.id)) ?? models.text[0];
  const image = models.image.find(model => /flash/.test(model.id)) ?? models.image[0];
  return { text: text?.id ?? '', image: image?.id ?? '' };
}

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

export type InlineImage = { mimeType: string; base64: string };
export type TextRequest = { system?: string; prompt: string; json?: boolean; search?: boolean; images?: InlineImage[]; temperature?: number };
export type TextAnswer = { text: string; sources: { title: string; url: string }[]; model: string };

// Writing (and reading photos). `search` lets Gemini look things up on Google, so ideas about what is trending come
// from the web instead of being made up; the pages it used are returned.
export async function generateText(key: string, model: string, request: TextRequest, base?: GeminiRoute): Promise<TextAnswer> {
  const parts = [...(request.images ?? []).map(image => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } })), { text: request.prompt }];
  const data = await geminiCall(key, `/models/${model}:generateContent`, { method: 'POST', timeout: request.search ? 90_000 : 60_000, base, body: {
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
  return { text, sources, model };
}

// Pictures with an image model ("Nano Banana" family). Returns the first image Gemini made.
export async function generateImage(key: string, model: string, request: { prompt: string; aspectRatio?: string; images?: InlineImage[] }, base?: GeminiRoute) {
  if (!model) throw new GeminiError('model_missing');
  const parts = [...(request.images ?? []).map(image => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } })), { text: request.prompt }];
  let data: Record<string, unknown>;
  try {
    data = await geminiCall(key, `/models/${model}:generateContent`, { method: 'POST', timeout: 150_000, base, body: {
      contents: [{ role: 'user', parts }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: request.aspectRatio ?? '1:1' } },
    } });
  } catch (error) {
    // The free tier has no quota for image models ("limit: 0"), so a quota refusal here means billing is needed.
    if (error instanceof GeminiError && error.code === 'quota') throw new GeminiError('image_paid', error.detail);
    throw error;
  }
  const candidate = firstCandidate(data);
  for (const part of candidate.content?.parts ?? []) {
    const inline = part.inlineData ?? (part.inline_data ? { mimeType: part.inline_data.mime_type, data: part.inline_data.data } : undefined);
    if (inline?.data && /^image\/(png|jpeg|webp)$/.test(inline.mimeType ?? '')) return { mimeType: inline.mimeType!, base64: inline.data, model };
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
