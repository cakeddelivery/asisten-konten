// Mode UI lane azka (perintah Cak 2026-12-25 02.39 WIB): sesudah lane
// azka aktif dan render Flow VPS/PC mati, tampilan tidak boleh rame/
// membingungkan. Satu predikat + filter dipakai semua permukaan
// (Beranda, CCTV/virtual office, Buat, Jadwal, Lainnya, popup, panel
// kesehatan, kartu konten, pengaturan, billing, versi) supaya elemen
// usang (kredit/saldo Flow, mesin render VPS/Desktop, storyboard gate,
// update connector PC render, lane tidak aktif, kegagalan lama Flow)
// disembunyikan/diganti HANYA di mode azka. Flag off = perilaku lama
// persis. Connector VPS posting TikTok tetap tampil sebagai jalur
// posting aktif. Murni, bisa dites.
//
// Prinsip UI/UX Pro Max yang diadopsi selektif (MIT, Copyright (c) 2024
// Next Level Builder; repo tidak diinstall, script tidak dijalankan):
// aksesibilitas kontras >=4.5:1, status selalu label teks (bukan warna
// saja), target sentuh >=44px, progressive disclosure, hierarki satu
// status utama. Aturan UI Cak (mobile-first, baris ramping, terang
// default) menang bila bertabrakan.

import { azkaStatusView, type AzkaLaneView } from './azka-status-view';
import type { Blocker } from './production-health';

export type AzkaUiStatus = {
  azka?: AzkaLaneView;
  queue?: { state: string; reason?: string | null; scheduledAt: string; title?: string; profileName?: string; account?: string; retry?: boolean }[];
  machines?: { machine: string; fresh?: boolean; busy?: boolean; reportedAt?: number }[];
  worker?: { posting?: boolean };
  health?: Blocker[];
};

/** True hanya bila lane azka benar-benar aktif (prop server atau status). */
export function isAzkaUi(input: boolean | AzkaUiStatus | undefined | null): boolean {
  if (typeof input === 'boolean') return input;
  return input?.azka?.enabled === true;
}

export type AzkaCapability = { key: string; label: string; tone: 'ok' | 'warn' | 'bad'; text: string };

const stripPrefix = (text: string, prefix: RegExp) => text.replace(prefix, '').trim();

/**
 * Ringkasan kesiapan mode azka: satu status render utama (azka + paket),
 * posting TikTok (connector segar saja), jadwal TikTok. Tidak ada baris
 * Google Flow/kredit/saldo/mesin render.
 */
export function azkaCapabilitySummary(status: AzkaUiStatus | undefined, now = Date.now()): AzkaCapability[] {
  if (!status?.azka?.enabled) return [{ key: 'azka', label: 'Render azka', tone: 'warn', text: 'memeriksa…' }];
  const view = azkaStatusView(status, now);
  const queue = status.queue ?? [];
  const scheduledNative = queue.filter(item => item.reason === 'tiktok_scheduled').length;
  const scheduleProblem = queue.filter(item => item.state === 'ready'
    && ['schedule_retry', 'schedule_unavailable'].includes(item.reason ?? '')).length;
  const urgent = filterAzkaHealth(status.health ?? []).filter(item => item.level === 'urgent' && !item.report).length;
  return [
    { key: 'azka', label: 'Render azka', tone: view.tone === 'warn' ? 'bad' : 'ok',
      text: stripPrefix(view.laneLine, /^Lane azka\s*/i) },
    ...(view.packageLine ? [{ key: 'azka-package', label: 'Paket azka',
      tone: view.packageWarn ? 'bad' as const : 'ok' as const, text: view.packageLine }] : []),
    { key: 'posting', label: 'Posting TikTok', tone: view.visibleMachines.length ? 'ok' : 'bad',
      text: stripPrefix(view.postingLine, /^Posting TikTok\s*/i) },
    { key: 'schedule', label: 'Jadwal TikTok', tone: scheduleProblem ? 'warn' : 'ok',
      text: scheduleProblem ? `${scheduleProblem} video belum terjadwal di TikTok, dicoba lagi otomatis`
        : scheduledNative ? `${scheduledNative} video terjadwal di TikTok` : 'belum ada yang perlu dijadwalkan' },
    ...(urgent ? [{ key: 'health', label: 'Produksi', tone: 'bad' as const,
      text: `${urgent} hal perlu tindakan (lihat peringatan di atas)` }] : []),
  ];
}

// Blocker lama yang hanya soal render Flow: tidak relevan saat azka yang
// merender. Posting TikTok, QC, keranjang kuning, azka, scheduler, dan
// backup tetap tampil.
const LEGACY_HEALTH = /^(pc-offline(:|$)|flow-|signed-out:flow(:|$)|worker-error(:|$))/;
const LEGACY_MAINTENANCE = /flow/i;

export function filterAzkaHealth<T extends { key: string; title?: string; body?: string }>(blockers: T[]): T[] {
  return blockers.filter(item => !LEGACY_HEALTH.test(item.key)
    && !(item.key.startsWith('maintenance-') && LEGACY_MAINTENANCE.test(`${item.key} ${item.title ?? ''}`)));
}

/** Mesin yang boleh tampil di mode azka: connector posting yang segar saja. */
export function azkaVisibleMachines<T extends { fresh?: boolean }>(machines: T[] | undefined): T[] {
  return (machines ?? []).filter(machine => machine.fresh === true);
}
