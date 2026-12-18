import { flowCreditEstimate, type FlowResolution } from './domain';
import { nextProduct, type Product } from './catalog';

// Prioritas adopsi KOCu (analisis 2026-12-17): wizard pemula, simulator
// kredit/ritme, Product Knowledge terstruktur, Character Studio per profil,
// rotasi produk berbobot, tren/hook, thumbnail A/B. Yang TIDAK diadopsi:
// penyimpanan sesi/cookie, rotator akun diam-diam, klaim views/cuan palsu,
// platform "segera" seolah tersedia. Semua fungsi di sini murni (tanpa I/O)
// supaya bisa diuji dan dipakai UI maupun server.

export type CharacterMode = 'faceless' | 'hands' | 'model';
export const characterModes: { id: CharacterMode; label: string; hint: string }[] = [
  { id: 'faceless', label: 'Tanpa Wajah', hint: 'Produk jadi bintang utama, suara narasi saja.' },
  { id: 'hands', label: 'Tangan Saja', hint: 'Tangan memegang/mencoba produk, wajah tidak tampil.' },
  { id: 'model', label: 'Model In Frame', hint: 'Model tampil berbicara dan mencoba produk.' },
];
export const isCharacterMode = (value: unknown): value is CharacterMode =>
  value === 'faceless' || value === 'hands' || value === 'model';

/** Instruksi visual mode karakter + Character Lock untuk prompt/storyboard. */
export function characterModeLine(mode: CharacterMode | undefined, lock?: string): string {
  const base = mode === 'faceless'
    ? 'Faceless presentation: no face on camera; the product fills the frame, voice-over only.'
    : mode === 'hands'
      ? 'Hands-only presentation: only natural hands holding/using the product, face never shown, voice-over only.'
      : 'Model in frame: the presenter speaks to camera and tries the product, expression matching the line.';
  const clean = (lock ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return clean ? `${base} CHARACTER LOCK (same in every scene): ${clean}` : base;
}

// --- Product Knowledge terstruktur -------------------------------------------
export type ProductKnowledge = {
  priceText?: string; benefits?: string; audience?: string; advantages?: string;
  variants?: string; stockNote?: string; serviceArea?: string; serviceHours?: string;
};
const KNOWLEDGE_FIELDS: [keyof ProductKnowledge, string][] = [
  ['priceText', 'Harga'], ['benefits', 'Manfaat'], ['audience', 'Target pembeli'],
  ['advantages', 'Keunggulan'], ['variants', 'Varian'], ['stockNote', 'Stok'],
  ['serviceArea', 'Area layanan'], ['serviceHours', 'Jam operasional'],
];
/** Gabungan field terstruktur menjadi teks knowledge yang dibaca penulis naskah. */
export function composeKnowledge(base: string, extra: ProductKnowledge | undefined): string {
  const parts = [base.replace(/\s+/g, ' ').trim()];
  for (const [key, label] of KNOWLEDGE_FIELDS) {
    const value = extra?.[key]?.replace(/\s+/g, ' ').trim();
    if (value) parts.push(`${label}: ${value}.`);
  }
  return parts.filter(Boolean).join(' ').slice(0, 1500);
}
export const knowledgeCompleteness = (extra: ProductKnowledge | undefined) => {
  const filled = KNOWLEDGE_FIELDS.filter(([key]) => extra?.[key]?.trim()).length;
  return { filled, total: KNOWLEDGE_FIELDS.length };
};

// --- Simulator kredit & ritme (sebelum generate) ------------------------------
export type CreditSimulation = {
  perVideo: number; perDay: number; perWeek: number; perMonth: number;
  videosFromBalance?: number; daysFromBalance?: number; balanceEnoughForDay?: boolean;
};
export function simulateCredits(input: {
  duration: string; resolution: FlowResolution; videosPerDay: number; balance?: number;
}): CreditSimulation {
  const perVideo = flowCreditEstimate(input.duration, input.resolution);
  const perDay = perVideo * Math.max(0, Math.floor(input.videosPerDay));
  const balance = input.balance !== undefined && Number.isFinite(input.balance) ? Math.max(0, Math.floor(input.balance)) : undefined;
  return {
    perVideo, perDay, perWeek: perDay * 7, perMonth: perDay * 30,
    ...(balance !== undefined && perVideo > 0 ? {
      videosFromBalance: Math.floor(balance / perVideo),
      daysFromBalance: perDay > 0 ? Math.floor(balance / perDay) : undefined,
      balanceEnoughForDay: balance >= perDay,
    } : {}),
  };
}

// --- Wizard pemula 3 langkah ---------------------------------------------------
export type WizardStep = { id: 'profil' | 'produk' | 'jadwal'; label: string; done: boolean; hint: string; href: string };
export function wizardSteps(input: {
  profileName?: string; persona?: string; products: number; scheduled: number; autopilot?: boolean;
}): WizardStep[] {
  return [
    { id: 'profil', label: 'Profil & jenis konten', done: !!(input.profileName?.trim() && input.persona),
      hint: 'Nama profil dan jenis usaha menentukan bahasa video.', href: '/dashboard/settings#profil' },
    { id: 'produk', label: 'Briefing Product Knowledge', done: input.products > 0,
      hint: 'Isi produk sekali: manfaat, target, keunggulan, foto asli.', href: '/dashboard/catalog' },
    { id: 'jadwal', label: 'Jadwal & Autopilot', done: input.scheduled > 0 || !!input.autopilot,
      hint: 'Atur jam tayang; storyboard dicek sebelum kredit Flow dipakai.', href: '/dashboard/schedule' },
  ];
}

// --- Rotasi produk berbobot (pratinjau) ---------------------------------------
/** Urutan produk berikutnya menurut bobot, tanpa mengulang produk berbobot 0. */
export function rotationPreview(products: Product[], count: number, used: string[] = []): Product[] {
  const order: Product[] = [];
  const history = [...used];
  for (let i = 0; i < Math.max(0, Math.floor(count)); i++) {
    const next = nextProduct(products, history);
    if (!next) break;
    order.push(next); history.push(next.id);
  }
  return order;
}
export const rotationShare = (products: Product[]) => {
  const total = products.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
  return products.map(item => ({ id: item.id, name: item.name,
    share: total > 0 ? Math.max(0, item.weight) / total : 0 }));
};

// --- Tren/hook & thumbnail A/B (tanpa metrik palsu) ----------------------------
/** Variasi hook deterministik dari nama produk + kata tren yang sudah ada. */
export function hookVariants(productName: string, trendWords: string[] = []): string[] {
  const name = productName.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Produk ini';
  const hooks = [
    `Kenapa ${name} ini beda?`,
    `Ternyata ${name} bisa begini!`,
    `${name} kok bisa begini? Seriusan?`,
    `${name}: yang wajib kamu tahu`,
  ];
  const word = trendWords.map(item => item.trim()).find(item => item && item.length <= 30);
  if (word) hooks.push(`${word}! ${name} ini jawabannya`);
  return [...new Set(hooks)].slice(0, 5);
}
export type ThumbnailVariant = { id: 'A' | 'B'; hook: string; composition: string };
/** Dua varian thumbnail untuk diuji; pemenang ditentukan performa nyata, bukan klaim. */
export function thumbnailVariants(productName: string, trendWords: string[] = []): ThumbnailVariant[] {
  const hooks = hookVariants(productName, trendWords);
  return [
    { id: 'A', hook: hooks[0], composition: 'Produk besar di tengah-bawah, hook di zona aman atas.' },
    { id: 'B', hook: hooks[1] ?? hooks[0], composition: 'Produk di sepertiga kiri, model bereaksi di kanan, hook di zona aman atas.' },
  ];
}
