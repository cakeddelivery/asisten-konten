import { z } from 'zod';
import { accountRequest, geminiFailure, reply } from '@/lib/account-request';
import { geminiText, parseJsonLoose, spaceOf } from '@/lib/gemini';

const input = z.object({
  topic: z.string().trim().max(160).optional(),
  persona: z.string().max(40),
  business: z.string().trim().max(80).optional(),
  category: z.string().trim().max(80).optional(),
  products: z.array(z.object({ name: z.string().max(100), knowledge: z.string().max(400) })).max(6).optional(),
});
const personaText: Record<string, string> = { SELLER: 'seller TikTok Shop', AFFILIATOR: 'affiliator TikTok', SERVICE: 'bisnis jasa', UMKM: 'UMKM dengan outlet' };
const str = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export type Idea = { title: string; goal: string; audience: string; hook: string; why: string; hashtags: string[]; evergreen: boolean };

// Raka: video ideas from what is actually being talked about in Indonesia, found with Google Search through the
// account's own Gemini key. The pages Gemini used come back with the ideas, so nothing is a made-up trend.
export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const parsed = input.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid_request' }, 400);
  const value = parsed.data;
  const today = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone: 'Asia/Jakarta' }).format(new Date());
  const products = (value.products ?? []).map(item => `- ${item.name}: ${item.knowledge.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n');
  try {
    const answer = await geminiText(spaceOf(account), {
      search: true, temperature: 0.9,
      system: 'Kamu Raka, periset konten TikTok Indonesia di tim Asiko. Kamu memakai pencarian Google untuk menemukan tren, momen, dan obrolan yang benar-benar sedang terjadi. Kamu tidak pernah mengarang tren.',
      prompt: [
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
      ].filter(Boolean).join('\n'),
    });
    const data = parseJsonLoose<{ ideas?: unknown[] }>(answer.text);
    const ideas: Idea[] = (Array.isArray(data?.ideas) ? data.ideas : []).flatMap(raw => {
      const item = raw as Record<string, unknown>;
      const idea = { title: str(item.title, 100), goal: str(item.goal, 200), audience: str(item.audience, 200), hook: str(item.hook, 120), why: str(item.why, 300),
        evergreen: item.evergreen === true, hashtags: (Array.isArray(item.hashtags) ? item.hashtags : []).map(tag => '#' + str(tag, 40).replace(/^#+/, '').replace(/[\s#,]+/g, '')).filter(tag => tag.length > 1).slice(0, 5) };
      return idea.title && idea.goal && idea.audience ? [idea] : [];
    }).slice(0, 6);
    if (!ideas.length) return reply({ code: 'empty', message: 'Raka belum menemukan ide. Coba lagi atau tulis topik yang lebih jelas.' }, 502);
    return reply({ ideas, sources: answer.sources, model: answer.model });
  } catch (error) { return geminiFailure(error); }
}
