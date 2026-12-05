import { parseJsonLoose } from './gemini-core';

// VIRAL WORDS OF THE MONTH: Indonesian slang and phrases that are trending on TikTok now, looked up on Google by
// Gemini (search grounding) once a week. The writers may use at most one of them in a video or caption, only
// where it fits naturally. Pure (prompt and parsing), so the server and the browser share it.
export type TrendWord = { word: string; meaning: string; example: string };

const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
export const monthName = (now = Date.now()) => { const d = new Date(now + 7 * 3600_000); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

export const trendSystem = 'Kamu peneliti tren bahasa media sosial Indonesia. Cari di Google, jangan mengarang. Jawab HANYA dengan JSON.';
export const trendPrompt = (now = Date.now()) => [
  `Cari kata, istilah gaul, atau frasa yang sedang viral dan sering dipakai di TikTok Indonesia pada ${monthName(now)} (bulan ini dan bulan lalu).`,
  'Pilih 12-20 yang AMAN dan cocok dipakai kreator untuk konten jualan atau review produk/jasa/kuliner: tidak kasar, tidak vulgar, tidak SARA, tidak politik, tidak menyindir kelompok, bukan nama orang/merek.',
  'Untuk tiap kata: arti singkat dan satu contoh kalimat jualan yang wajar (maksimal 10 kata).',
  'Jawab hanya JSON: {"words":[{"word": string, "meaning": string, "example": string}]}',
].join('\n');

// Words that must never be suggested, whatever the web says is trending.
const UNSAFE = /\b(anjing|anjir|anjay|bangsat|babi|goblok|tolol|bego|kontol|memek|ngentot|jancok|jancuk|cuk|asu|tai|bacot|sialan|kafir|cebong|kampret|kadrun|pki|seks|sex|bokep|sange|mabok|judi|slot|gacor|pinjol)\b/i;
export function cleanTrendWords(value: unknown): TrendWord[] {
  const list = (value as { words?: unknown })?.words;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  return list.flatMap(item => {
    const word = String((item as TrendWord)?.word ?? '').replace(/\s+/g, ' ').trim();
    const meaning = String((item as TrendWord)?.meaning ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const example = String((item as TrendWord)?.example ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const key = word.toLowerCase();
    if (!word || word.length > 30 || word.split(' ').length > 4 || !/^[\p{L}\p{N} '’!?.-]+$/u.test(word) || seen.has(key)) return [];
    if (UNSAFE.test(`${word} ${meaning} ${example}`)) return [];
    seen.add(key);
    return [{ word, meaning, example }];
  }).slice(0, 20);
}
export const parseTrendWords = (text: string) => cleanTrendWords(parseJsonLoose(text));

// How a writer is told about them: optional, at most one, never forced.
export function trendRule(words: TrendWord[]) {
  if (!words.length) return '';
  return '- Kata viral bulan ini (opsional): pakai PALING BANYAK SATU, hanya bila wajar dan cocok untuk produk ini, jangan dipaksakan dan jangan di kalimat ajakan: '
    + words.slice(0, 12).map(item => `"${item.word}" (${item.meaning})`).join('; ') + '.';
}
