import { parseJsonLoose } from './gemini-core';
import { DIALECTS, rupiah, type Dialect, type Food } from './food';
import { captionCta, kindOf, lexiconRules, misfit, productKind } from '../../connector/product-lexicon.mjs';
import { trendRule, type TrendWord } from './trend-words';

// AI copywriter for captions and video prompts. When the provider is unreachable or answers with
// something unusable, callers fall back to the local templates, so production never stalls on copy.
const providerUrl = (process.env.ASKO_AI_URL ?? 'https://api.kelontongai.id/v1').replace(/\/$/, '');
const providerModel = process.env.ASKO_AI_MODEL ?? 'deepseek-v4.1-flash';
const apiKey = () => process.env.ASKO_AI_API_KEY;
export const aiCopywriterConfigured = () => !!apiKey();

type BriefLike = { title: string; goal: string; audience: string; tone?: string; persona: string; cta: string; restrictions?: string };
// `food` and `dialect`: a culinary review (UMKM offline, Kuliner) names the outlet's real price and is spoken in the
// creator's dialect.
// `kind`: what is sold (connector/product-lexicon.mjs); read from the persona, category and the product's own words
// when not given.
type ProductLike = { name: string; knowledge: string; category?: string; food?: Food; dialect?: string; kind?: string };
// What a writer is also told: viral words of the month, and lines/openings of the latest videos to avoid repeating.
export type StyleOptions = { trends?: TrendWord[]; avoidLines?: string[] };
export const kindFor = (brief: Pick<BriefLike, 'persona' | 'title'>, product?: ProductLike) =>
  product?.kind ?? productKind({ persona: brief.persona, category: product?.category, name: product?.name ?? brief.title, knowledge: product?.knowledge });
// HOW each persona talks: an affiliate recommends what they tried, a seller offers their own goods, a service
// provider invites a consultation, a local business invites people to come by.
const VOICES: Record<string, string> = {
  AFFILIATOR: 'Gaya: kreator yang merekomendasikan dari pengalaman sendiri ("aku nemu", "aku coba"), jujur, santai, bukan pemilik toko.',
  SELLER: 'Gaya: pemilik toko online yang menawarkan barangnya sendiri, meyakinkan, ramah, fokus keunggulan produk.',
  SERVICE: 'Gaya: penyedia jasa profesional yang menawarkan bantuan, menunjukkan hasil dan proses kerja, mengajak konsultasi; jangan menyebut "barang" atau "produk".',
  UMKM_OFFLINE: 'Gaya: pemilik usaha lokal yang hangat, mengajak orang sekitar datang langsung, menyebut suasana dan kekhasan tempat.',
};
const voiceOf = (persona: string) => VOICES[persona] ?? VOICES.SELLER;
const avoidRule = (lines?: string[]) => {
  const list = [...new Set((lines ?? []).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 12);
  return list.length ? '- Kalimat harus BARU: jangan mengulang atau meniru kalimat video sebelumnya ini: ' + list.map(line => `"${line.slice(0, 80)}"`).join('; ') + '.' : '';
};
// The first word of a text that does not fit the product's kind (e.g. "bagus" for a drink), or undefined.
export const textMisfit = (text: string, kind: string) => misfit(text, kind) as string | undefined;
const dialectName = (id?: string) => DIALECTS[(id && id in DIALECTS ? id : 'netral') as Dialect];

// A writer answers one system + user message with JSON text, or undefined when it cannot. The default is the
// server-wide provider above; an account with its own Gemini key passes a Gemini writer instead.
export type Writer = (messages: {role:'system'|'user'; content:string}[], maxTokens?: number) => Promise<string | undefined>;

// The server-wide provider (ASKO_AI_URL / ASKO_AI_MODEL / ASKO_AI_API_KEY), any OpenAI-compatible chat API.
export function chat(messages: {role:'system'|'user'; content:string}[], maxTokens = 900) {
  const key = apiKey();
  if (!key) return Promise.resolve(undefined);
  // The provider occasionally answers with an empty message; a short pause and up to three tries make a result reliable.
  // Some OpenAI-compatible providers (e.g. some models on NVIDIA's API) refuse `response_format`: after one 400 the
  // request is sent without it; the prompts ask for JSON anyway and the answer is parsed loosely.
  let jsonMode = true;
  const attempt = () => fetch(providerUrl + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ model: providerModel, messages, temperature: 0.7, max_tokens: maxTokens, ...(jsonMode ? { response_format: {type:'json_object'} } : {}) }),
    signal: AbortSignal.timeout(45_000),
    redirect: 'error',
  }).then(async response => {
    if (response.status === 400 && jsonMode) { jsonMode = false; throw Error('ai_copy_json_mode'); }
    if (!response.ok) throw Error('ai_copy_unavailable');
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text === 'string' && text.trim()) return text.trim();
    throw Error('ai_copy_empty');
  }).catch(() => undefined);
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  return (async () => {
    for (let tries = 0; tries < 3; tries++) {
      const result = await attempt();
      if (result) return result;
      if (tries < 2) await wait(700 * (tries + 1));
    }
    return undefined;
  })();
}
const str = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const tag = (value: unknown) => '#' + str(value).replace(/^#+/, '').replace(/[\s#,]+/g, '');

// The caption speaks AS the account owner/creator to viewers. A greeting that
// names a person ('Hai Diana, aku nemu...') addresses the owner on her own
// account, so it is stripped; generic viewer greetings (bestie/kak/teman) stay.
const VIEWER_GREETING = /^(bestie|kak|kakak|teman|teman-teman|semuanya|guys|bunda|sista|sayang)$/i;
export function stripOwnerGreeting(value: string) {
  return value.replace(/^(hai|halo|hei)\s+([\p{L}][\p{L}'-]{1,30})\s*[,!:]\s*/iu,
    (whole, _greet, name) => VIEWER_GREETING.test(name) ? whole : '')
    .replace(/^\s*([a-z])/, (_m, ch: string) => ch.toUpperCase());
}
export function cleanAiCaption(value: string) {
  return stripOwnerGreeting(value.replace(/#dibuatdengan[ \t]*ai(?![\p{L}\p{N}_])/giu, '').trim()).slice(0, 1800);
}

const NO_PRICE = /\brp\.?\s?\d|\d+\s?(ribu|rb|k|juta|jt)\b|\bharga\b|\bdiskon\b|%/i;
// Tags that say nothing about the video: TikTok does not reward them and they crowd out specific ones.
const GENERIC_TAG = /^#(fyp|fypシ|foryou|foryoupage|viral|tiktok|xyzbca|trending)$/i;

// `avoidTags`: hashtags of the account's latest videos, so each video gets its own set instead of the same five.
export async function aiCaption(brief: BriefLike, product?: ProductLike, write: Writer = chat, options: { avoidTags?: string[] } & StyleOptions = {}) {
  const kind = kindFor(brief, product);
  const avoid = [...new Set((options.avoidTags ?? []).map(item => tag(item).toLowerCase()))].slice(0, 30);
  const messages = (retry?: string): Parameters<Writer>[0] => [
    { role: 'system', content: 'Kamu copywriter TikTok Indonesia yang menulis caption penjualan yang relevan dan menarik, dengan kosakata yang kaya dan tepat untuk jenis produknya. Jawab HANYA dengan JSON objek, tanpa teks lain.' },
    { role: 'user', content: [
      'Buat caption TikTok Indonesia untuk video singkat berikut.', '',
      'Produk/judul: ' + (product?.name ?? brief.title),
      'Kategori: ' + (product?.category ?? '-'),
      'Deskripsi produk: ' + (product?.knowledge ?? '-'),
      'Tujuan video: ' + brief.goal,
      'Untuk siapa: ' + brief.audience,
      'Nada: ' + (brief.tone ?? 'Santai'),
      'Ajakan: ' + brief.cta,
      'Batasan: ' + (brief.restrictions ?? '-'), '',
      lexiconRules(kind),
      voiceOf(brief.persona), '',
      'Aturan:',
      '- Sudut pandang KREATOR pemilik akun yang bicara ke penonton: jangan menyapa nama pemilik akun/profil/orang tertentu (jangan "Hai <nama>, aku nemu..."); sapa penonton umum saja atau langsung ke hook.',
      '- Pembuka (hook) 1 kalimat yang langsung menarik perhatian target.',
      '- Isi 1-2 kalimat manfaat atau detail SPESIFIK dari deskripsi produk, bukan basa-basi.',
      '- Satu CTA saja: ajakan berkomentar ATAU checkout sesuai kolom Ajakan, jangan dua-duanya dalam satu caption.',
      '- Ajakan singkat sesuai kolom Ajakan dan jenis produk, contoh yang tepat: "' + captionCta(kind, brief.cta) + '"',
      '- Variasikan kosakata: pilih sinonim yang segar, jangan mengulang kata pujian yang sama.',
      ...[trendRule(options.trends ?? []), avoidRule(options.avoidLines)].filter(Boolean),
      ...(product?.food ? [
        '- Ini review kuliner: sebut nama outlet ' + product.food.outlet + ' di ' + product.food.location + ' dan harganya persis ' + rupiah(product.food.price) + ' (jangan angka lain).',
        ...(product.food.order ? ['- Ajakan pesan: ' + product.food.order] : []),
        '- 3-6 hashtag spesifik: nama menu, kuliner, dan kota/daerah ' + product.food.location + '. Tanpa hashtag generik (#fyp, #viral, #foryou, #tiktok).',
      ] : [
        '- Tanpa menyebut harga, angka rupiah, atau diskon.',
        '- 3-6 hashtag spesifik: produk, kategori, manfaat, dan kota bila ada. Tanpa hashtag generik (#fyp, #viral, #foryou, #tiktok).',
      ]),
      ...(avoid.length ? ['- Kombinasi hashtag harus berbeda dari video sebelumnya: pakai paling banyak 2 hashtag dari daftar ini: ' + avoid.join(' ')] : []),
      '- Tanpa klaim yang tidak ada di deskripsi produk.',
      ...(retry ? [retry] : []),
      'JSON: {"hook": string, "body": string, "cta": string, "hashtags": string[]}',
    ].join('\n') },
  ];
  type Answer = {hook?: unknown; body?: unknown; cta?: unknown; hashtags?: unknown};
  let parsed: Answer = parseJsonLoose(await write(messages(), 500) ?? '') ?? {}; // a fenced or prefixed JSON answer is accepted; anything else falls back to the template
  // A word that does not fit the product (a drink called "bagus") gets one rewrite; a second miss uses the template.
  const joined = () => [parsed.hook, parsed.body, parsed.cta].map(str).join(' ');
  // No price anywhere outside a culinary review: a caption naming harga/Rp/
  // diskon gets one rewrite, then the template (which never names a price).
  const wrong = textMisfit(joined(), kind) ?? (!product?.food && NO_PRICE.test(joined()) ? 'harga' : undefined);
  if (wrong) {
    parsed = parseJsonLoose(await write(messages(`- PERBAIKI: jawaban sebelumnya memakai kata "${wrong}" yang tidak boleh dipakai. Tulis ulang tanpa kata itu, tanpa menyebut harga/nominal/diskon, dan tanpa menyapa nama pemilik akun.`), 500) ?? '') ?? {};
    if (textMisfit(joined(), kind) || (!product?.food && NO_PRICE.test(joined()))) return undefined;
  }
  const hashtags = Array.isArray(parsed.hashtags)
    ? [...new Set(parsed.hashtags.map(tag).filter(item => item.length > 1 && !GENERIC_TAG.test(item)))].slice(0, 6) : [];
  const result = [str(parsed.hook), str(parsed.body), str(parsed.cta), hashtags.join(' ')].filter(Boolean).join('\n\n');
  return str(parsed.hook) && result.length >= 30 ? cleanAiCaption(result) : undefined;
}

export type AiClipPlan = { seconds: number; action: string; dialogue: string; camera: string };

export type AiDirection = { lines: string[]; product_notes: string };

// Spoken Indonesian lines and product facts for the video. The prompt planner keeps its tested timeline and
// uses each line in the beat whose speech window it fits.
// Spoken lines never name a price: it differs per channel and changes with promos, and the cart shows the real one.

export async function aiVideoDirection(brief: BriefLike, product: ProductLike | undefined, write: Writer = chat, options: StyleOptions = {}) {
  const kind = kindFor(brief, product);
  if (product?.food) return aiFoodDirection(product as ProductLike & { food: Food }, write, kind, options);
  const answer = await write([
    { role: 'system', content: 'Kamu penulis naskah video TikTok Indonesia. Jawab HANYA dengan JSON objek, tanpa teks lain.' },
    // Kept short on purpose: this provider answers the short form reliably and may return nothing for a long one.
    { role: 'user', content: [
      'Tulis naskah lisan video TikTok tentang ' + (product?.name ?? brief.title) + '.',
      'Produk: ' + (product?.knowledge ?? brief.goal).slice(0, 400),
      'Nada: ' + (brief.tone ?? 'Santai') + '. Audiens: ' + brief.audience.slice(0, 80) + '.',
      'Ajakan di akhir: ' + brief.cta + '.',
      lexiconRules(kind),
      voiceOf(brief.persona),
      ...[trendRule(options.trends ?? []), avoidRule(options.avoidLines)].filter(Boolean),
      'Aturan struktur (fungsi, bukan urutan shot tetap): "lines" berisi 4-6 kalimat Bahasa Indonesia pendek mengikuti hook -> relate -> bukti -> satu CTA. Kalimat 1 hook konflik/pertanyaan/bukti maksimal 7 kata, langsung di detik 0, tanpa sapaan nama pemilik akun/profil dan tanpa judul datar. Kalimat relate menyebut masalah/target penonton. Kalimat bukti hanya klaim yang BISA DITUNJUKKAN visualnya dalam aksi (air meluncur, barang masuk, gigitan, tugas selesai); klaim yang tidak terlihat dibuang, close-up logo/kain diam tidak dihitung bukti. Total naskah video 10 detik maksimal 22 kata, tanpa jeda kosong. Satu CTA saja di kalimat terakhir: checkout ATAU komentar sesuai kolom Ajakan, jangan dua-duanya dan jangan tambah follow/share. Tanpa bahasa Inggris, tanpa klaim di luar deskripsi produk, tanpa menyebut harga, angka rupiah, atau diskon (harga tampil di keranjang, bukan di video). Gaya natural kreator manusia asli: reaksi sebelum penjelasan, bahasa lisan secukupnya (nih/tuh/begini), bukan katalog.',
      '"product_notes" adalah SATU kalimat ringkas FAKTA PRODUK dari deskripsi (bukan ringkasan tugas), maksimal 20 kata.',
      'Jawab hanya JSON: {"lines": string[], "product_notes": string}',
    ].join('\n') },
  ], 500);
  let parsed: {lines?: unknown; product_notes?: unknown} = {};
  parsed = parseJsonLoose(answer ?? '') ?? {}; // no direction: the scripted lines are used
  const lines = Array.isArray(parsed.lines) ? parsed.lines.map(line => str(line).slice(0, 160)).filter(line => line && !/\b(the|and|with|this|that|please|click|check)\b/i.test(line) && !NO_PRICE.test(line) && !textMisfit(line, kind)).slice(0, 8) : [];
  // The model sometimes describes its own task instead of the product; only a short, factual-looking note is used.
  const rawNotes = str(parsed.product_notes);
  const notes = (rawNotes.length <= 200 && !/kalimat|naskah|video|audiens|alur/i.test(rawNotes) ? rawNotes : '').slice(0, 300);
  // The product description is always a safe source of facts, so a bad note never loses the AI's spoken lines.
  const product_notes = notes || (product?.knowledge ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return lines.length >= 3 && product_notes ? { lines, product_notes } satisfies AiDirection : undefined;
}

export async function aiVideoPrompt(brief: BriefLike, product: ProductLike | undefined, options: {duration: number; resolution: string; voice: 'female'|'male'}, write: Writer = chat) {
  const answer = await write([
    { role: 'system', content: 'Kamu sutradara video AI Indonesia. Jawab HANYA dengan JSON objek, tanpa teks lain.' },
    { role: 'user', content: [
      'Tulis rancangan klip untuk video vertikal 9:16 (Google Flow / Veo) dari brief berikut.', '',
      'Produk/judul: ' + (product?.name ?? brief.title),
      'Deskripsi produk: ' + (product?.knowledge ?? '-'),
      'Tujuan: ' + brief.goal,
      'Audiens: ' + brief.audience,
      'Nada: ' + (brief.tone ?? 'Santai'),
      'Ajakan di akhir: ' + brief.cta,
      'Karakter: ' + (options.voice === 'male' ? 'laki-laki Indonesia akhir 20-an' : 'perempuan Indonesia akhir 20-an') + ', karakter yang sama tampil di seluruh klip.',
      'Durasi total ' + options.duration + ' detik, resolusi ' + options.resolution + '. Setiap klip 3-10 detik, maksimal 4 klip, total TEPAT ' + options.duration + ' detik.', '',
      'Aturan:',
      '- Klip pertama langsung aksi konkret di detik pertama; tidak ada karakter diam atau berjalan kosong.',
      '- Tiap klip satu aksi dengan awal dan akhir, satu teknik kamera, satu kalimat dialog Bahasa Indonesia yang selesai sebelum klip berakhir.',
      '- Tanpa teks di layar, tanpa subtitle, tanpa logo, tanpa musik.',
      'JSON: {"clips": [{"seconds": number, "action": string, "dialogue_id": string, "camera": string}]}',
    ].join('\n') },
  ], 700);
  let clips: unknown;
  clips = parseJsonLoose<{clips?: unknown}>(answer ?? '')?.clips; // else the scripted planner is used
  if (!Array.isArray(clips) || clips.length < 1 || clips.length > 4) return undefined;
  const plan: AiClipPlan[] = clips.map(clip => ({
    seconds: Number((clip as {seconds?: unknown}).seconds),
    action: str((clip as {action?: unknown}).action).slice(0, 500),
    dialogue: str((clip as {dialogue_id?: unknown}).dialogue_id).slice(0, 200),
    camera: str((clip as {camera?: unknown}).camera).slice(0, 80),
  }));
  if (plan.some(clip => !(clip.seconds >= 3 && clip.seconds <= 10) || !clip.action || !clip.dialogue)) return undefined;
  if (plan.reduce((sum, clip) => sum + clip.seconds, 0) !== options.duration) return undefined;
  return plan;
}

// Review kuliner: the seven spoken lines between the hook and the price line, in order (connector/food-review.mjs
// FOOD_AI_SHOTS), in the creator's dialect. Positions matter, so a weak line is kept in its place: the planner
// replaces any line it cannot use (too long, English, a number) with its own template line for that shot.
async function aiFoodDirection(product: ProductLike & { food: Food }, write: Writer, kind = 'makanan', options: StyleOptions = {}) {
  const food = product.food;
  const answer = await write([
    { role: 'system', content: 'Kamu penulis naskah video review kuliner TikTok Indonesia. Jawab HANYA dengan JSON objek, tanpa teks lain.' },
    { role: 'user', content: [
      'Tulis naskah lisan review kuliner tentang ' + product.name + ' di ' + food.outlet + ', ' + food.location + '.',
      'Produk: ' + product.knowledge.slice(0, 400),
      food.highlight ? 'Keunikan: ' + food.highlight + '.' : '',
      'Logat: ' + dialectName(product.dialect) + '. Tulis dalam Bahasa Indonesia santai dengan kata-kata khas logat itu, ramah, jujur, tidak lebay.',
      '"lines" berisi TEPAT 7 kalimat pendek (maksimal 12 kata), berurutan:',
      '1) sapaan di depan outlet dan sebut lokasinya; 2) perkenalkan ' + food.outlet + ' dan keunikannya; 3) sebut menu andalan ' + product.name + ';',
      '4) pamer menu ke kamera; 5) detail rasa, bumbu, atau tekstur dari deskripsi; 6) reaksi jujur setelah gigitan pertama;',
      '7) ajakan: ' + (food.order || 'mampir ke ' + food.outlet) + '.',
      'Tanpa bahasa Inggris, tanpa angka atau harga (harga diucapkan di bagian lain), tanpa klaim di luar deskripsi.',
      lexiconRules(kind),
      ...[trendRule(options.trends ?? []), avoidRule(options.avoidLines)].filter(Boolean),
      '"product_notes" adalah SATU kalimat ringkas FAKTA PRODUK dari deskripsi, maksimal 20 kata.',
      'Jawab hanya JSON: {"lines": string[], "product_notes": string}',
    ].filter(Boolean).join('\n') },
  ], 600);
  const parsed: {lines?: unknown; product_notes?: unknown} = parseJsonLoose(answer ?? '') ?? {};
  // A line with a word that does not fit (a drink "dimakan") keeps its place but is replaced by the template line.
  const lines = Array.isArray(parsed.lines) ? parsed.lines.map(line => { const text = str(line).slice(0, 160); return text && !textMisfit(text, kind) ? text : '-'; }).slice(0, 7) : [];
  const notes = str(parsed.product_notes);
  const product_notes = (notes.length <= 200 ? notes : '') || product.knowledge.replace(/\s+/g, ' ').trim().slice(0, 300);
  return lines.length === 7 && product_notes ? { lines, product_notes: product_notes.slice(0, 300) } satisfies AiDirection : undefined;
}
