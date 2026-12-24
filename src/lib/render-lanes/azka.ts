// Lane render azka.video (API resmi berbayar) untuk ASIKO.
//
// Keputusan Cak 2026-12-25: lane azka fokus utama (Diana dulu),
// connector Flow VPS/PC dinonaktifkan sementara lewat flag yang sama,
// suara model + lipsync dari azka sendiri (tanpa ElevenLabs).
// Flag ASIKO_AZKA_LANE: off (bawaan) | internal | on.
// Kunci API hanya dari env server ASIKO_AZKA_API_KEY, tidak pernah
// masuk UI, log, atau laporan.

export type AzkaLaneMode = 'off' | 'internal' | 'on';

export function azkaLaneMode(env: Record<string, string | undefined> = process.env): AzkaLaneMode {
  const value = env.ASIKO_AZKA_LANE?.trim().toLowerCase();
  return value === 'on' || value === 'internal' ? value : 'off';
}

export function azkaLaneEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return azkaLaneMode(env) !== 'off';
}

/** Durasi resmi azka: 5/8/10/15 detik. Scene final pendek tetap generate 5. */
export function nextAzkaDuration(finalSeconds: number): 5 | 8 | 10 | 15 {
  if (finalSeconds <= 5) return 5;
  if (finalSeconds <= 8) return 8;
  if (finalSeconds <= 10) return 10;
  return 15;
}

export type AzkaReferenceRole = 'model' | 'product' | 'background' | 'first-frame';
export type AzkaReference = { role: AzkaReferenceRole; dataUrl: string };

const ROLE_LINE: Record<AzkaReferenceRole, string> = {
  model: 'the MODEL, keep her/his exact face and identity in every scene',
  product: 'the PRODUCT being sold, keep its exact colour, motif, shape and details, never swap it for another product',
  background: 'the BACKGROUND location, keep this exact room/place consistent across scenes, only the camera angle changes',
  'first-frame': 'the FIRST FRAME storyboard still for this scene, start from this exact framing',
};

/** Baris suara wajib tiap scene: scene detail pun tidak boleh bisu. */
export function azkaSpeechLine(part: string, line: string | undefined): string {
  const clean = (line ?? '').replace(/\s+/g, ' ').trim();
  if (clean) return clean;
  const key = part.toLowerCase();
  if (key.includes('cta')) return 'Cek keranjang kuning ya.';
  if (key.includes('detail')) return 'Lihat detailnya, rapi banget.';
  if (key.includes('try')) return 'Dipakai langsung juga nyaman banget.';
  return 'Lihat ini, bagus banget.';
}

export type AzkaSceneInput = {
  prompt: string;
  line?: string;
  part?: string;
  references: AzkaReference[];
  finalSeconds: number;
  resolution?: '720p' | '1080p';
};

export type AzkaVideoRequest = {
  prompt: string;
  mode: 'r2v' | 'i2v' | 't2v';
  references?: string[];
  ratio: '9:16';
  duration: 5 | 8 | 10 | 15;
  resolution: '720p' | '1080p';
};

/**
 * Petakan satu scene brief terkunci ke request azka.
 * Suara model lahir di azka: prompt mewajibkan dialog Indonesia persis
 * baris VO scene itu dengan gerak bibir lip-sync, selesai di dalam
 * jendela final scene (klip generate 5 detik dipotong saat edit).
 */
export function azkaSceneRequest(input: AzkaSceneInput): AzkaVideoRequest {
  const refs = input.references.slice(0, 7);
  const line = azkaSpeechLine(input.part ?? '', input.line);
  const finalSeconds = Math.max(1, Math.round(input.finalSeconds * 10) / 10);
  const roleLines = refs.map((ref, index) => `Reference image ${index + 1} is ${ROLE_LINE[ref.role]}.`);
  const prompt = [
    ...roleLines,
    input.prompt.replace(/\s+/g, ' ').trim(),
    `The model speaks Indonesian out loud with natural voice and exact lip-sync to this line, starting at second 0: "${line}"`,
    `The spoken line and the main action must be complete inside the first ${finalSeconds} seconds; after that the same action continues naturally, never frozen, never silent with a gap longer than 1 second.`,
    'Photorealistic vertical 9:16 video, no on-screen text, no watermark, hands and fingers anatomically correct, first frame bright never black.',
  ].filter(Boolean).join(' ');
  return {
    prompt,
    mode: refs.length ? 'r2v' : 't2v',
    ...(refs.length ? { references: refs.map(ref => ref.dataUrl) } : {}),
    ratio: '9:16',
    duration: nextAzkaDuration(finalSeconds),
    resolution: input.resolution ?? '720p',
  };
}

export class AzkaError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export type AzkaTask = {
  id: string;
  status: 'proses' | 'selesai' | 'gagal' | string;
  hasil_url?: string | null;
  pesan_error?: string | null;
  durasi_detik?: number | null;
};

// Status akun dari API resmi GET /api/v1/status saja (bukan studio/sesi).
// Dinormalisasi allowlist: hanya field ini yang boleh keluar dari klien,
// jadi nilai API key tidak pernah ikut tampil walau API mengirimnya.
export type AzkaStatus = {
  ok: boolean;
  aktif: boolean;
  paket?: string;
  berlakuSampai?: number; // epoch ms
  sibuk?: boolean;
  sumberProses?: string;
  namaKunci?: string;
  hariIni?: { total: number; sukses: number; gagal: number; proses: number };
};

const cleanText = (value: unknown, max = 80) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
const cleanCount = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

export function normalizeAzkaStatus(raw: Record<string, unknown>): AzkaStatus {
  const hari = raw.hari_ini && typeof raw.hari_ini === 'object'
    ? raw.hari_ini as Record<string, unknown> : undefined;
  const berlaku = raw.berlaku_sampai ?? raw.berlakuSampai;
  return {
    ok: raw.ok === true,
    aktif: raw.aktif === true,
    paket: cleanText(raw.paket),
    berlakuSampai: typeof berlaku === 'number' && Number.isFinite(berlaku) && berlaku > 0
      ? berlaku : undefined,
    sibuk: typeof raw.sibuk === 'boolean' ? raw.sibuk : undefined,
    sumberProses: cleanText(raw.sumber_proses ?? raw.sumberProses ?? raw.sumber, 40),
    namaKunci: cleanText(raw.nama_kunci ?? raw.namaKunci ?? raw.key_name ?? raw.nama),
    hariIni: hari ? {
      total: cleanCount(hari.total), sukses: cleanCount(hari.sukses),
      gagal: cleanCount(hari.gagal), proses: cleanCount(hari.proses),
    } : undefined,
  };
}

type FetchLike = typeof fetch;

export class AzkaClient {
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly base: string;

  constructor(apiKey: string, fetchImpl: FetchLike = fetch, base = 'https://azka.video') {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.base = base;
  }

  private async call<T>(method: string, path: string, payload?: unknown): Promise<T> {
    const response = await this.fetchImpl(this.base + path, {
      method,
      redirect: 'manual',
      headers: {
        // Tanpa header normal azka menjawab 403 non-JSON (terbukti 2026-12-25).
        'User-Agent': 'ASIKO/1.0 (+https://asistenkonten.my.id)',
        Accept: 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
        ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    });
    const text = await response.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* error non-JSON */ }
    if (!response.ok) {
      const code = typeof body.error === 'string' ? body.error
        : typeof body.code === 'string' ? body.code
        : `azka_http_${response.status}`;
      throw new AzkaError(response.status, code.slice(0, 200));
    }
    return body as T;
  }

  async status(): Promise<AzkaStatus> {
    return normalizeAzkaStatus(await this.call<Record<string, unknown>>('GET', '/api/v1/status'));
  }

  submitVideo(request: AzkaVideoRequest): Promise<AzkaTask> {
    return this.call<AzkaTask>('POST', '/api/v1/video', request);
  }

  task(id: string): Promise<AzkaTask> {
    return this.call<AzkaTask>('GET', `/api/v1/tasks/${encodeURIComponent(id)}`);
  }

  /** Hasil wajib diunduh <10 menit sesudah selesai; header normal wajib. */
  async download(url: string): Promise<Buffer> {
    const response = await this.fetchImpl(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'ASIKO/1.0 (+https://asistenkonten.my.id)',
        Accept: 'video/mp4,*/*',
      },
    });
    if (!response.ok) throw new AzkaError(response.status, `azka_download_${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }
}

/** Klien dari env server; undefined bila kunci belum diisi Cak. */
export function azkaClientFromEnv(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: FetchLike = fetch,
): AzkaClient | undefined {
  const key = env.ASIKO_AZKA_API_KEY?.trim();
  return key ? new AzkaClient(key, fetchImpl) : undefined;
}

/** Kombinasi durasi clip lane azka (keputusan Cak 2026-12-25):
 * video final minimal 15 detik 720p, kombinasi menyesuaikan
 * kompleksitas produk/brief, bukan satu pola kaku. Skor dari
 * panjang pengetahuan produk + kategori; total <15 tidak pernah
 * keluar dari fungsi ini dan ditolak lagi di QC deliver. */
export function azkaClipPlan(complexity: number): number[] {
  if (complexity >= 4) return [8, 8, 5];
  if (complexity >= 2) return [5, 5, 5, 5];
  return [5, 5, 5];
}

export function azkaComplexity(knowledge: string | undefined, category: string | undefined): number {
  const length = knowledge?.trim().length ?? 0;
  let score = length > 900 ? 3 : length > 450 ? 2 : length > 180 ? 1 : 0;
  if (/elektronik|kecantikan|skincare|suplemen|kesehatan/i.test(category ?? '')) score += 1;
  return score;
}

export const AZKA_MIN_FINAL_SECONDS = 15;
