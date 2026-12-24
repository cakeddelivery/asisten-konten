export const personaCTAs: Record<string, string[]> = {
  AFFILIATOR: ['Keranjang kuning'], SELLER: ['Keranjang kuning'], SERVICE: ['WhatsApp', 'Website'], UMKM_OFFLINE: ['Lokasi outlet', 'WhatsApp', 'Reservasi'],
};
// Total video length, in seconds. Each is told in Flow clips of 3-10 s, cut where a sentence has ended, with at
// most 3 joins. 8 s is one clip of three short lines (at most four words each), the cheapest video: 24 credits.
export const flowClipDurations = ['8', '10', '15', '20', '25', '30'] as const;
export type FlowDuration = typeof flowClipDurations[number];
export const defaultFlowDuration = '10';
export const flowMaxClipSeconds = 10;
// The most clips one video is cut into. The real count follows the script and is decided when the prompt is written.
export const flowMaxClips = 5;
// Default render terkunci 360p (Cak, 2026-12-19): hemat kredit, bisa jadi
// banyak konten. 720p hanya pilihan eksplisit yang sudah tersimpan/dipilih.
export const defaultFlowResolution: FlowResolution = '360p';
export type FlowResolution = '360p' | '720p';
// What a video of `duration` seconds costs in Flow credits, to show the user
// before they render and to pick a Flow account that can pay for it. Brief
// terkunci 8/10 detik = 5 scene terpisah, tiap scene digenerate minimum
// 4 detik lalu dipotong: kredit mengikuti durasi GENERATE (20 detik), bukan
// durasi final — 20 kredit di 360p, 60 di 720p. Durasi 15-30 detik tetap
// grammar lama: 3 kredit/detik di 720p, 1/detik di 360p. Flow's own quote
// at render time stays final; the renderer reports what was really charged.
export function flowCreditEstimate(duration: string, resolution: FlowResolution) {
  if (!flowClipDurations.some(value => value === duration)) return 0;
  const seconds = Number(duration);
  const generated = seconds <= 10 ? 20 : seconds;
  return resolution === '720p' ? generated * 3 : generated;
}
// The choice as the user reads it: the length and what it costs, so the cheapest one is easy to spot.
export function durationLabel(duration: string, resolution: FlowResolution, azkaMode = false) {
  if (azkaMode) return `${duration} detik`;
  return `${duration} detik · ${flowCreditEstimate(duration, resolution)} kredit${duration === defaultFlowDuration ? ' (brief terkunci 5 scene)' : ''}`;
}
// Posting times (WIB) suggested for a number of videos a day: evening first, the busiest time on TikTok in
// Indonesia, then spread over the day. Every account can change them in Produksi akun.
export function recommendedTimes(quantity: 1 | 3 | 5 | 10) {
  return (quantity === 1 ? ['19:00'] : quantity === 3 ? ['09:00','15:00','19:00'] : quantity === 5 ? ['09:00','12:00','15:00','19:00','21:00']
    : ['08:00','11:00','14:00','17:00','19:00','20:00','21:00','22:00','23:00','23:30']).slice(0, quantity);
}
const validTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
// The times a person typed: valid, without duplicates, in order.
export function cleanTimes(values: string[]) { return [...new Set(values.filter(validTime))].sort(); }

export function nextRecommendedSlot(now: number, times: string[], scheduledAt: string[] = []) {
  const scheduled = new Set(scheduledAt.map(value => Math.floor(Date.parse(value) / 60_000)));
  const choices = [...new Set(times.filter(value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)))].sort();
  const localToday = new Date(now + 7 * 60 * 60 * 1000);
  const dayZero = Date.UTC(localToday.getUTCFullYear(), localToday.getUTCMonth(), localToday.getUTCDate());
  for (let offset = 0; offset < 31; offset++) {
    const day = new Date(dayZero + offset * 86_400_000).toISOString().slice(0,10);
    for (const time of choices) {
      const instant = Date.parse(`${day}T${time}:00+07:00`);
      if (instant <= now + 60_000 || scheduled.has(Math.floor(instant / 60_000))) continue;
      return new Date(instant).toISOString();
    }
  }
  return new Date(now + 24 * 60 * 60 * 1000).toISOString();
}
// `resolution` is optional so a brief saved before resolutions existed is still a valid Brief; it renders at the locked 360p default.
export type Brief = { title: string; persona: string; goal: string; audience: string; tone: string; duration: string; resolution?: FlowResolution; restrictions: string; cadence: string; cta: string };
export function validateBrief(brief: Brief, used: number, quota: number): string | null {
  if (Object.values(brief).some(value => !value.trim())) return 'Lengkapi semua bagian briefing terlebih dahulu.';
  const limits: [keyof Brief, number, string][] = [['title',100,'Topik'],['goal',200,'Manfaat utama'],['audience',200,'Untuk siapa'],['tone',100,'Gaya penyampaian'],['restrictions',300,'Hal yang harus dihindari'],['cadence',150,'Catatan'],['cta',80,'Ajakan']];
  for (const [field, max, label] of limits) { const length = (brief[field] ?? '').trim().length; if (length > max) return `${label} terlalu panjang (${length} dari maksimal ${max} huruf). Persingkat lalu coba lagi.`; }
  if (!personaCTAs[brief.persona]?.includes(brief.cta)) return 'CTA tidak sesuai dengan persona profil Anda.';
  if (used >= quota) return 'Kuota video paket Anda sudah habis. Pilih paket lain untuk melanjutkan.';
  if (!flowClipDurations.some(duration => duration === brief.duration)) return 'Pilih durasi 8, 10, 15, 20, 25, atau 30 detik.';
  return null;
}
export function validateSchedule(date: string, scheduled: string[], now = Date.now(), contentId?: string): string | null {
  const timestamp = Date.parse(date);
  if (!Number.isFinite(timestamp) || timestamp <= now) return 'Pilih tanggal dan jam di masa mendatang.';
  if (contentId && scheduled.includes(contentId)) return 'Konten ini sudah memiliki jadwal.';
  return null;
}
export function jakartaToUTC(date: string, time: string): string { return new Date(`${date}T${time}:00+07:00`).toISOString(); }
export function eligibleCommission(input: {isFirstPayment: boolean; plan: string; affiliateUserId: string; userId: string}) {
  return input.isFirstPayment && input.plan !== 'FREE' && input.affiliateUserId !== input.userId;
}

/** Human, specific save-failure text from the workspace PUT status/code. */
export function saveErrorMessage(status: number, code?: string, detail?: string): string {
  if (status === 502 || status === 503 || status === 504) return 'Server sedang diperbarui sesaat, briefing belum tersimpan. Tunggu ±30 detik lalu coba lagi sekali.';
  if (code === 'quota') return 'Kuota video paket sudah penuh, briefing belum tersimpan. Hapus konten lama atau naik paket, lalu coba lagi.';
  if (code === 'invalid_workspace') return 'Briefing belum tersimpan karena ada data yang tidak valid' + (detail ? ` (${detail})` : '') + '. Periksa isian yang ditandai, lalu coba lagi — tidak ada draft ganda yang dibuat.';
  if (status === 413 || code === 'too_large') return 'Briefing belum tersimpan karena data ruang kerja terlalu besar. Hapus draft lama yang tidak dipakai, lalu coba lagi.';
  if (status === 401) return 'Sesi login berakhir, briefing belum tersimpan. Masuk lagi, lalu tekan Mulai produksi sekali lagi.';
  if (status === 403) return 'Penyimpanan ditolak server (asal halaman tidak dikenal). Muat ulang halaman dari asistenkonten.my.id, lalu coba lagi.';
  if (status === 503) return 'Server sedang tidak bisa menyimpan. Briefing belum tersimpan; tunggu sebentar lalu coba lagi.';
  return 'Penyimpanan gagal dikonfirmasi. Periksa Draft & caption sebelum mencoba lagi agar tidak dobel.';
}
