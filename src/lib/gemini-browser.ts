// Gemini from the person's own browser. Used when Google refuses the server's location: the browser (in Indonesia)
// makes the same calls with the account's own key, and only the results go to the Asiko server.
import { aiCaption, aiVideoDirection, type AiDirection, type Writer } from './ai-copywriter';
import { ideasPrompt, ideasSystem, parseIdeas, type IdeaInput } from './ai-ideas';
import { cleanLook, lookPrompt, portraitPrompt, settingPrompt, type Gender } from './ai-prompts';
import { teamPortraitPrompt } from './ai-team';
import { parseTrendWords, trendPrompt, trendSystem, type TrendWord } from './trend-words';
import { GeminiError, geminiMessages, generateImage, generateText, listModels } from './gemini-core';

type Settings = { key: string; textModel: string; imageModel: string };
let cached: Promise<Settings> | undefined;
// The key and models, read once per page from the account's own settings.
async function settings(): Promise<Settings> {
  cached ??= (async () => {
    const [status, key] = await Promise.all([
      fetch('/api/account/ai', { cache: 'no-store' }).then(r => r.json()),
      fetch('/api/account/ai/key', { cache: 'no-store' }).then(r => (r.ok ? r.json() : {}) as Promise<{ key?: string }>),
    ]);
    if (!status?.connected || typeof key.key !== 'string') throw new GeminiError('not_connected');
    return { key: key.key, textModel: status.textModel, imageModel: status.imageModel };
  })();
  try { return await cached; } catch (error) { cached = undefined; throw error; }
}
export function forgetGeminiSettings() { cached = undefined; }
export const geminiErrorMessage = (error: unknown) => error instanceof GeminiError ? geminiMessages[error.code] + (error.detail && !['location', 'image_paid'].includes(error.code) ? ' (' + error.detail.slice(0, 160) + ')' : '') : geminiMessages.unavailable;

// Checks a key from the browser (when the server may not reach Gemini) and returns the models it may use.
export async function checkKeyInBrowser(key: string) { return listModels(key); }
export async function modelsInBrowser() { return listModels((await settings()).key); }

const writer = (s: Settings, onError: (error: unknown) => void): Writer => async messages => {
  try {
    return (await generateText(s.key, s.textModel, { json: true, system: messages.filter(m => m.role === 'system').map(m => m.content).join('\n'),
      prompt: messages.filter(m => m.role === 'user').map(m => m.content).join('\n\n') })).text;
  } catch (error) { onError(error); return undefined; }
};

// Sari and Bima: caption and spoken lines, with the same prompts the server uses.
export async function captionInBrowser(brief: Parameters<typeof aiCaption>[0], product?: Parameters<typeof aiCaption>[1]) {
  const s = await settings();
  let problem: unknown;
  const write = writer(s, error => { problem = error; });
  const trends = await activeTrendWords();
  const [caption, direction] = await Promise.all([aiCaption(brief, product, write, { trends }), aiVideoDirection(brief, product, write, { trends })]);
  return { caption, direction: direction as AiDirection | undefined, problem };
}

// This month's viral words as the server keeps them (empty when there are none or the server cannot be reached).
async function activeTrendWords(): Promise<TrendWord[]> {
  try {
    const value = await fetch('/api/ai/trends', { cache: 'no-store' }).then(r => r.json()) as { words?: TrendWord[]; active?: string[] };
    const active = new Set((value.active ?? []).map(word => word.toLowerCase()));
    return (value.words ?? []).filter(item => active.has(item.word.toLowerCase()));
  } catch { return []; }
}

// Kosakata viral: the owner's browser searches Google with Gemini (when the server's location is refused) and the
// server keeps the list for every writer, Autopilot included.
export async function trendsInBrowser() {
  const s = await settings();
  const answer = await generateText(s.key, s.textModel, { search: true, temperature: 0.4, system: trendSystem, prompt: trendPrompt() });
  const words = parseTrendWords(answer.text);
  if (!words.length) throw new GeminiError('unavailable', 'no_words');
  const saved = await fetch('/api/ai/trends', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ words, sources: answer.sources.slice(0, 8) }) });
  if (!saved.ok) throw new GeminiError('unavailable', 'save_failed');
  return words.length;
}

// Raka: ideas with Google Search.
export async function ideasInBrowser(input: IdeaInput) {
  const s = await settings();
  const answer = await generateText(s.key, s.textModel, { search: true, temperature: 0.9, system: ideasSystem, prompt: ideasPrompt(input) });
  return { ideas: parseIdeas(answer.text), sources: answer.sources };
}

// Karakter: a portrait from a description, then its written look.
export async function portraitInBrowser(gender: Gender, description: string) {
  const s = await settings();
  const picture = await generateImage(s.key, s.imageModel, { prompt: portraitPrompt(gender, description), aspectRatio: '3:4' });
  const look = await describeInBrowser(picture.mimeType, picture.base64).catch(() => cleanLook(description));
  return { ...picture, look };
}
export async function describeInBrowser(mimeType: string, base64: string) {
  const s = await settings();
  return cleanLook((await generateText(s.key, s.textModel, { prompt: lookPrompt, images: [{ mimeType, base64 }], temperature: 0.2 })).text);
}

// Foto Tim AI.
export async function teamPortraitInBrowser(look: string) {
  const s = await settings();
  return generateImage(s.key, s.imageModel, { prompt: teamPortraitPrompt(look), aspectRatio: '1:1' });
}

// Background konten: Gemini reads the place in a background photo.
export async function describeSettingInBrowser(mimeType: string, base64: string) {
  const s = await settings();
  return cleanLook((await generateText(s.key, s.textModel, { prompt: settingPrompt, images: [{ mimeType, base64 }], temperature: 0.2 })).text);
}
