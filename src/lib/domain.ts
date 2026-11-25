export const personaCTAs: Record<string, string[]> = {
  AFFILIATOR: ['Keranjang kuning'], SELLER: ['Keranjang kuning'], SERVICE: ['WhatsApp', 'Website'], UMKM_OFFLINE: ['Lokasi outlet', 'WhatsApp', 'Reservasi'],
};
export type Brief = { title: string; persona: string; goal: string; audience: string; tone: string; duration: string; restrictions: string; cadence: string; cta: string };
export function validateBrief(brief: Brief, used: number, quota: number): string | null {
  if (Object.values(brief).some(value => !value.trim())) return 'Lengkapi semua bagian briefing terlebih dahulu.';
  if (!personaCTAs[brief.persona]?.includes(brief.cta)) return 'CTA tidak sesuai dengan persona profil Anda.';
  if (used >= quota) return 'Kuota video paket Anda sudah habis. Pilih paket lain untuk melanjutkan.';
  if (!['15','30','60'].includes(brief.duration)) return 'Pilih durasi 15, 30, atau 60 detik.';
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
