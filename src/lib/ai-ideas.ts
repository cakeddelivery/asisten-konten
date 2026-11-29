import { parseJsonLoose } from './gemini-core';

// Raka's research: the prompt and the reading of the answer, shared by the server and the browser.
export type IdeaInput = { topic?: string; persona: string; business?: string; category?: string; products?: { name: string; knowledge: string }[] };
export type Idea = { title: string; goal: string; audience: string; hook: string; why: string; hashtags: string[]; evergreen: boolean };
const personaText: Record<string, string> = { SELLER: 'seller TikTok Shop', AFFILIATOR: 'affiliator TikTok', SERVICE: 'bisnis jasa', UMKM_OFFLINE: 'UMKM dengan outlet' };
const str = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export const ideasSystem = 'Kamu Raka, periset konten TikTok Indonesia di tim Asiko. Kamu memakai pencarian Google untuk menemukan tren, momen, dan obrolan yang benar-benar sedang terjadi. Kamu tidak pernah mengarang tren.';
export function ideasPrompt(value: IdeaInput, now = new Date()) {
  const today = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone: 'Asia/Jakarta' }).format(now);
  const products = (value.products ?? []).map(item => `- ${item.name}: ${item.knowledge.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n');
  return [
    `Hari ini ${today}.`,
    `Usaha: ${value.business || '-'} (${personaText[value.persona] ?? 'usaha'}${value.category ? ', kategori ' + value.category : ''}).`,
    products ? 'Produk/layanan:\n' + products : '',
    value.topic ? 'Topik yang diminta: ' + value.topic : 'Topik bebas, sesuaikan dengan usaha ini.',
    '',
    'Cari di Google tren, momen (hari besar, tanggal gajian, promo nasional, musim), dan topik yang sedang ramai di Indonesia minggu ini yang relevan dengan usaha di atas.',
    'Lalu tulis 5 ide video TikTok 10-30 detik. Setiap ide harus bisa dibuat dengan satu pemeran berbicara ke kamera.',
    'Aturan:',
    '- "title": nama produk atau topik video, maksimal 80 karakter.',
    '- "goal": manfaat utama untuk penonton, satu kalimat, maksimal 150 karakter.',
    '- "audience": untuk siapa, maksimal 120 karakter.',
    '- "hook": kalimat pembuka lisan, maksimal 12 kata, Bahasa Indonesia sehari-hari.',
    '- "why": kenapa ide ini relevan SEKARANG, sebut tren atau momennya. Jika tidak ada tren yang cocok, tulis alasan umum dan isi "evergreen": true.',
    '- "hashtags": 3-5 hashtag spesifik tanpa #fyp, #viral, #foryou.',
    '- Tanpa klaim yang tidak ada di informasi produk.',
    'Jawab HANYA JSON: {"ideas":[{"title":string,"goal":string,"audience":string,"hook":string,"why":string,"evergreen":boolean,"hashtags":string[]}]}',
  ].filter(Boolean).join('\n');
}
export function parseIdeas(text: string): Idea[] {
  const data = parseJsonLoose<{ ideas?: unknown[] }>(text);
  return (Array.isArray(data?.ideas) ? data.ideas : []).flatMap(raw => {
    const item = raw as Record<string, unknown>;
    const idea = { title: str(item.title, 100), goal: str(item.goal, 200), audience: str(item.audience, 200), hook: str(item.hook, 120), why: str(item.why, 300),
      evergreen: item.evergreen === true, hashtags: (Array.isArray(item.hashtags) ? item.hashtags : []).map(tag => '#' + str(tag, 40).replace(/^#+/, '').replace(/[\s#,]+/g, '')).filter(tag => tag.length > 1).slice(0, 5) };
    return idea.title && idea.goal && idea.audience ? [idea] : [];
  }).slice(0, 6);
}
