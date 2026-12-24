// Klien Groq server-side untuk naskah VO + prompt visual per produk
// (perintah Cak 2026-12-25: tiap konten berbeda, VO lebih manusiawi,
// Gemini ditolak lokasi di VPS). Kunci dari env server diisi Cak
// sendiri; tidak pernah tampil di UI/log. Groq gagal -> pemanggil
// memakai template brief terkunci, produksi tidak berhenti.
import { DatabaseSync } from 'node:sqlite';

export type GroqScript = {
  hook: string;
  lines: string[];
  visual: string[];
  caption: string;
  hashtags: string[];
};

// Model cepat multibahasa di Groq; bisa diganti lewat env tanpa deploy
// ulang kode bila katalog Groq berubah.
export const GROQ_DEFAULT_MODEL = 'llama-3.3-70b-versatile';

export function groqModel(env: Record<string, string | undefined> = process.env): string {
  return env.ASIKO_GROQ_MODEL?.trim() || GROQ_DEFAULT_MODEL;
}

// Rem biaya/rate: panggilan Groq per hari dibatasi env (bawaan 200,
// cukup untuk 150 konten + retry), cache brief per produk+angle
// membuat konten produk sama tidak membakar kuota berulang.
export function groqDailyMax(env: Record<string, string | undefined> = process.env): number {
  const value = Number(env.ASIKO_GROQ_DAILY_MAX);
  return Number.isInteger(value) && value > 0 ? value : 200;
}

const PRICE = /(rp\.?\s?\d|ribu|juta|\d+\s?rb\b|harga)/i;

/** Validasi keluaran Groq sebelum render: skema, jumlah scene, nama
 * produk disebut, CTA keranjang kuning di baris terakhir, hook tanpa
 * harga dan tanpa sapaan akun sendiri. Gagal = undefined (fallback). */
export function parseGroqScript(raw: string, productName: string, scenes: number): GroqScript | undefined {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length >= 3 && v.length <= max
    ? v.trim() : undefined;
  const list = (v: unknown, max: number, min = 3) => Array.isArray(v) && v.length === scenes
    && v.every(entry => typeof entry === 'string' && entry.trim().length >= min && entry.length <= max)
    ? (v as string[]).map(entry => entry.trim()) : undefined;
  const hook = text(item.hook, 90);
  const lines = list(item.lines, 220);
  const visual = list(item.visual, 600, 1);
  const caption = text(item.caption, 300);
  const hashtags = Array.isArray(item.hashtags)
    ? item.hashtags.filter((tag): tag is string => typeof tag === 'string' && /^#[\w]+$/.test(tag)).slice(0, 8)
    : [];
  if (!hook || !lines || !visual || !caption) return undefined;
  const name = productName.trim().toLowerCase();
  if (name && !lines.join(' ').toLowerCase().includes(name.split(' ')[0])) return undefined;
  if (!/keranjang kuning/i.test(lines[lines.length - 1])) return undefined;
  if (PRICE.test(hook) || PRICE.test(lines[0])) return undefined;
  if (/hai\s+(diana|asiko)/i.test(hook)) return undefined;
  return { hook, lines, visual, caption, hashtags };
}

function db(): DatabaseSync | undefined {
  const path = process.env.ASKO_DB_PATH;
  if (!path) return undefined;
  try {
    const handle = new DatabaseSync(path);
    handle.exec(`CREATE TABLE IF NOT EXISTS groq_brief_cache(
      cache_key TEXT PRIMARY KEY, script TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS groq_daily(day TEXT PRIMARY KEY, calls INTEGER NOT NULL DEFAULT 0)`);
    return handle;
  } catch { return undefined; }
}

export type GroqBriefInput = {
  productName: string;
  knowledge?: string;
  angle: string;
  scenes: number;
  persona?: string;
  cta?: string;
  avoidLines?: string[];
};

/** Minta naskah ke Groq; undefined pada kunci kosong, rem harian,
 * timeout, kuota, atau keluaran tidak lolos validasi. */
export async function groqScript(input: GroqBriefInput,
  fetchImpl: typeof fetch = fetch): Promise<GroqScript | undefined> {
  const key = process.env.ASIKO_GROQ_API_KEY?.trim();
  if (!key) return undefined;
  const cacheKey = `${input.productName}|${input.angle}|${input.scenes}`;
  const handle = db();
  try {
    if (handle) {
      const cached = handle.prepare('SELECT script FROM groq_brief_cache WHERE cache_key=?')
        .get(cacheKey) as { script: string } | undefined;
      if (cached) return parseGroqScript(cached.script, input.productName, input.scenes);
      const day = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      const row = handle.prepare('SELECT calls FROM groq_daily WHERE day=?').get(day) as
        { calls: number } | undefined;
      if ((row?.calls ?? 0) >= groqDailyMax()) return undefined;
      handle.prepare(`INSERT INTO groq_daily(day,calls) VALUES(?,1)
        ON CONFLICT(day) DO UPDATE SET calls=calls+1`).run(day);
    }
    const system = [
      'Kamu penulis naskah video TikTok Shop Bahasa Indonesia yang manusiawi, hangat, tidak kaku.',
      'Kunci brief ASIKO: nama produk WAJIB disebut; hook di detik 0 langsung masalah/manfaat;',
      'tanpa harga di hook; tanpa sapaan nama akun sendiri; baris terakhir CTA cek keranjang kuning;',
      'tiap baris VO satu kalimat utuh yang enak diucapkan model di depan kamera, lipsync natural;',
      'variasikan hook, angle, dan kalimat dari konten lain produk yang sama.',
      `Balas HANYA JSON: {"hook":string,"lines":string[${input.scenes}],"visual":string[${input.scenes}],"caption":string,"hashtags":string[]}`,
      'visual = prompt visual Inggris per scene (model memegang/menunjukkan produk, background profil), tanpa teks di gambar.',
    ].join(' ');
    const user = [
      `Produk: ${input.productName}`,
      input.knowledge ? `Pengetahuan produk: ${input.knowledge.slice(0, 1500)}` : '',
      `Angle konten ini: ${input.angle}`,
      input.persona ? `Persona model: ${input.persona}` : '',
      input.cta ? `CTA profil: ${input.cta}` : '',
      input.avoidLines?.length ? `Jangan ulangi kalimat ini: ${input.avoidLines.slice(0, 5).join(' | ')}` : '',
      `Jumlah scene: ${input.scenes}. Scene terakhir CTA keranjang kuning.`,
    ].filter(Boolean).join('\n');
    const response = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: groqModel(),
        temperature: 0.9,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return undefined;
    const payload = await response.json() as {
      choices?: { message?: { content?: string } }[];
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) return undefined;
    const script = parseGroqScript(content, input.productName, input.scenes);
    if (script && handle) {
      handle.prepare('INSERT OR REPLACE INTO groq_brief_cache(cache_key,script,created_at) VALUES(?,?,?)')
        .run(cacheKey, content, Date.now());
    }
    return script;
  } catch {
    return undefined;
  } finally {
    handle?.close();
  }
}
