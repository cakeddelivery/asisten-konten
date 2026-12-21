'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, CalendarClock, CheckCircle2, Clapperboard, Cloud, Download, Hourglass, Images, LoaderCircle, Monitor, Power, RotateCcw, Send, Server, TriangleAlert, X } from 'lucide-react';
import { disablePush, enablePush, pushDeviceList, pushState, sendTestPush, standalone, type PushDevice, type PushState } from '@/lib/push-client';
import type { Blocker } from '@/lib/production-health';
import { failCode, failName } from '@/lib/fail-code';
import { RENDER_AHEAD_MS } from '@/lib/render-ahead';
import { CONNECTOR_BRIEF_RELEASE, briefStateOf, briefStateText } from '@/lib/connector-brief';
import { flowCreditSummary } from '@/lib/flow-credit-summary';
import { Modal } from './ui';
import { Storyboard } from './storyboard';
import { SubmitButton } from './submit-feedback';
import { FullscreenVideo } from './video-thumb';
import { VersionInfoPanel } from './version-info';
import type { WebVersionInfo } from '@/lib/version-info';

export type QueueItem = { draftId: string; scheduledAt: string; state: 'queued' | 'rendering' | 'ready' | 'posting' | 'posted' | 'post_failed' | 'failed' | 'not_queued' | 'skipped'; reason: string | null; retry?: boolean; detail?: string; title?: string; profileId?: string; profileName?: string; account?: string; suggest?: string[]; postingSince?: number | null; postingLeaseUntil?: number | null; autoRetry?: { kind: 'post' | 'schedule' | 'verify'; attempt: number; budget: number; nextAt?: number | null; owner?: boolean; waiting?: 'backoff' | 'due' | 'connector'; sinceAt?: number | null };
  render?: { renderedAt?: number | null; machine?: string | null; release?: number | null; hash?: string | null; briefVersion?: string | null }; proof?: { aiLabelAt?: number | null; contentCheckAt?: number | null; coverAt?: number | null; handedAt?: number | null; url?: string | null; proofAt?: number | null; productAt?: number | null; captionAt?: number | null; accountAt?: number | null; account?: string | null } };
export type FlowStatus = {
  code?: string; online?: boolean;
  production?: { requiresPcOn: boolean; message: string };
  sessions?: unknown[];
  worker?: { running: boolean; configured: boolean; renderer: boolean; busy: boolean; posting?: boolean; lastError: string | null; handled?: number; failed?: number; posted?: number };
  profiles?: { id: string; status: string; credits: number | null; account?: string | null; accounts?: FlowAccount[]; scanState?: string | null; scanReason?: string | null; scannedAt?: string | null; scanProgress?: ScanProgress | null; chromeDeadSince?: string | null; chromeDeadReason?: string | null; chromeReopenNextAt?: number | null; machine?: string; fresh?: boolean }[];
  queue?: QueueItem[];
  lastReportAt?: number | null;
  machines?: { machine: string; profiles: number; renderer: boolean; busy: boolean; screen?: boolean; fresh?: boolean; reportedAt?: number; resources?: MachineResources; version?: string; release?: number; briefVersion?: string; flowReady?: boolean; storyboardBlocked?: string; scanProgress?: ScanProgress | null; update?: MachineUpdate; autoScan?: AutoScan | null; uiWatch?: { everyMs?: number; heartbeat?: { at?: string; state?: string; reason?: string | null }; windows?: { profileId?: string; flow?: { hash?: string; at?: string; changedAt?: string | null } | null; tiktok?: { hash?: string; at?: string; changedAt?: string | null } | null }[] } | null }[];
  connectorBundle?: { release?: number | null; hash?: string | null; briefVersion?: string };
  webVersion?: WebVersionInfo;
  resources?: MachineResources;
  scheduler?: { lastRun: number | null; error: string | null };
  autopilot?: { lastRun: number | null; created: number; lastCreatedAt: number | null; problems: Record<string, string>; diagnostics?: Record<string, { code: string; account: string; profiles: string[]; detail: string }> };
  // What stops production now (lib/production-health), worked out by the server.
  health?: Blocker[];
};
const autopilotProblems: Record<string, string> = {
  no_products: 'belum ada produk aktif di profil ini (menu Produk)', no_business_profile: 'akun TikTok ini belum terhubung ke profil bisnis',
  quota_full: 'kuota konten penuh; hapus konten lama yang sudah tayang',
};
export type AutoScan = { everyMs?: number; lastAt?: string | null; nextAt?: string | null; state?: string; reason?: string | null; oldestBalanceReadAt?: string | null; batchSize?: number; paceMs?: number; totalMemGb?: number };
export type MachineUpdate = { state?: string; at?: string; fromRelease?: number; toRelease?: number; note?: string };
/** Self-update lane in owner words; empty when there is nothing to say. */
export function machineUpdateText(update?: MachineUpdate | null, release?: number | null, briefRelease: number = CONNECTOR_BRIEF_RELEASE): string {
  // A connector too old to report an update lane (pre-2026121806) must
  // still say why it has not risen: its only update path is maintenance,
  // queued behind the account scan while held. Restarting it restarts
  // the scan and pushes the update further away.
  if (!update?.state) return release && release < briefRelease
    ? `connector lama rilis ${release}; pembaruan otomatis menunggu perawatan/scan selesai (jangan restart berulang)`
    : '';
  const to = update.toRelease ? ` ke rilis ${update.toRelease}` : '';
  switch (update.state) {
    case 'checking': return 'memeriksa pembaruan connector…';
    case 'downloading': return `mengunduh pembaruan connector${to}…`;
    case 'restarting': return `pembaruan connector${to} terpasang; dimulai ulang otomatis`;
    case 'waiting_idle': return `pembaruan connector${to} menunggu pekerjaan selesai, lalu dimulai ulang otomatis`;
    case 'failed': return `pembaruan connector gagal${update.note ? ': ' + update.note : ''}; dicoba lagi otomatis`;
    case 'diverged': return 'versi connector berbeda dari server; perlu pemasangan ulang';
    case 'current': return 'connector versi terbaru';
    case 'off': return 'pembaruan otomatis tidak aktif di mesin ini';
    default: return '';
  }
}
export type MachineResources = {
  held?: boolean; reason?: string | null;
  ram?: { usedPercent?: number | null }; swap?: { usedPercent?: number | null };
  disk?: { freeBytes?: number | null; usedPercent?: number | null };
  openWindows?: number; activeWindows?: number; maxActiveWindows?: number;
};
export type ScanProgress = { state: 'scanning' | 'done' | 'timeout' | 'cancelled' | 'failed'; startedAt?: string; updatedAt?: string;
  done?: number; total?: number | null; currentAuthUser?: number | null; currentAccount?: string | null; reason?: string | null;
  results?: { authUser?: number; account?: string | null; state?: string; reason?: string | null }[] };
export type FlowAccount = { authUser?: number; account?: string; credits?: number | null; creditsReadAt?: string | null; problem?: string; gate?: string; resting?: boolean; restingUntil?: number; refresh?: string | null; refreshKind?: string | null; refreshAt?: string | null; scanState?: string | null; scanReason?: string | null; scannedAt?: string | null };
export type PcState = 'wait' | 'off' | 'warn' | 'busy' | 'ok' | 'queue';

export { failName };
// Why a post through the connector's Chrome window (TikTok Studio) stopped.
const postNames: Record<string, string> = {
  tiktok_login_required: 'TikTok minta login ulang di jendela Chrome connector', captcha: 'TikTok menampilkan captcha; selesaikan lewat VNC',
  captcha_after_post: 'captcha muncul setelah Post; dicek dulu ke TikTok agar tidak dobel', product_link_unavailable: 'akun ini belum bisa menautkan produk (tombol Add link tidak ada); dicoba lagi otomatis',
  product_not_found: 'produk tidak ditemukan di etalase akun; dicoba lagi otomatis', product_not_attached: 'produk gagal ditautkan; dicoba lagi otomatis', rate_limited: 'TikTok membatasi posting (terlalu sering)',
  publication_uncertain: 'Post sudah ditekan tapi konfirmasi tidak terbaca; dicek dulu ke TikTok agar tidak dobel, lalu dicoba lagi otomatis', browser_post_interrupted: 'posting terputus (connector dinyalakan ulang); dicek dulu ke TikTok agar tidak dobel, lalu dicoba lagi otomatis', verifying_tiktok: 'memeriksa TikTok Studio agar tidak dobel', verify_absent_retry: 'tidak ditemukan di TikTok; diposting ulang otomatis',
  caption_not_set: 'caption tidak masuk', post_button_disabled: 'tombol Post tidak aktif', post_timeout: 'posting terlalu lama di TikTok Studio, dihentikan sebelum Post ditekan', video_unavailable: 'video tidak bisa diunduh dari server',
  qc_failed: 'ditahan cek visual (karakter tidak konsisten); tonton dulu',
  skipped_overdue: 'terlewat — dilewati otomatis, tidak di-retry sistem; tekan Coba lagi bila mau diposting',
  proof_unverified: 'terlewat — bukti link TikTok belum terverifikasi; tidak diposting ulang, tekan Coba lagi untuk memeriksa dulu',
  verify_unverified: 'terlewat — hasil posting belum terverifikasi; tekan Coba lagi untuk memeriksa dulu agar tidak dobel',
  qc_regenerated: 'QC sistem membuat ulang video; posting otomatis dilanjutkan tanpa menunggu Anda',
  ai_label_not_set: 'label AI belum aktif; video tidak diposting, dicoba lagi otomatis',
  content_check_not_set: 'pengecekan konten belum aktif; video tidak diposting, dicoba lagi otomatis',
  schedule_retry: 'penjadwalan TikTok dicoba lagi otomatis',
  schedule_unavailable: 'penjadwalan TikTok belum berhasil sesudah dicoba otomatis; video tetap tayang tepat pada jamnya',
  post_status_unknown: 'TikTok tidak memberi kabar hasil posting; dicek dulu ke TikTok agar tidak dobel', shop_post_failed: 'TikTok Shop menolak posting',
  cart_unavailable: 'ditahan: ID produk TikTok Shop tidak ditemukan, keranjang kuning tidak bisa dipasang. Isi ID di Produk lalu coba posting lagi',
  shop_creator_disconnected: 'ditahan: akun TikTok Shop profil ini tidak tersambung, keranjang kuning tidak bisa dipasang',
  tiktok_window_missing: 'jendela Chrome akun ini tidak menyala', chrome_unreachable: 'Chrome connector tidak menjawab', cdp_unreachable: 'Chrome connector tidak menjawab',
};
const postName = (code: string | null) => !code ? 'gagal' : postNames[code] ?? (code.startsWith('ui_changed_') ? 'halaman TikTok berubah (' + code.slice(11) + ')' : code);
const waitNames: Record<string, string> = {
  no_tiktok: 'belum ada akun TikTok untuk konten ini', tiktok_disconnected: 'akun TikTok konten ini sudah tidak tersambung', no_production: 'produksi akun TikTok ini belum diatur',
  production_off: 'produksi otomatis akun ini dimatikan', waiting_scheduler: 'masuk antrean sebentar lagi',
};

const problemNames: Record<string, string> = {
  account_not_in_window: 'tidak login di jendela Flow connector', account_mismatch: 'jendela membuka akun lain',
  flow_not_ready: 'belum login atau belum ada proyek', account_age_restricted: 'perlu verifikasi umur di Google',
};
// The viewer's own Indonesian zone name (WIB, WITA, WIT), from the browser's time zone.
function zoneName(timeZone: string) {
  if (['Asia/Jakarta', 'Asia/Pontianak'].includes(timeZone)) return 'WIB';
  if (timeZone === 'Asia/Makassar') return 'WITA';
  if (timeZone === 'Asia/Jayapura') return 'WIT';
  return new Intl.DateTimeFormat('id-ID', { timeZoneName: 'short' }).formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value ?? '';
}
const clock24 = (text: string) => text.replace(/(\d{1,2}):(\d{2})\s?(AM|PM)/i, (_, h, m, ap) => `${String((Number(h) % 12) + (/pm/i.test(ap) ? 12 : 0)).padStart(2, '0')}:${m}`);
// When Flow refills an account, in the viewer's time zone on a 24-hour clock, e.g. "reset harian 11:21 WIB".
export function resetText(item: FlowAccount, now = new Date()) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = item.refreshAt ? new Date(item.refreshAt) : undefined;
  if (at && !Number.isNaN(at.getTime())) {
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(at);
    if (item.refreshKind !== 'date') return `reset harian ${time} ${zoneName(timeZone)}`;
    const sameDay = (a: Date, b: Date) => a.toLocaleDateString('en-CA', { timeZone }) === b.toLocaleDateString('en-CA', { timeZone });
    const tomorrow = new Date(now.getTime() + 86_400_000);
    const day = sameDay(at, now) ? 'hari ini' : sameDay(at, tomorrow) ? 'besok' : at.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone });
    return `reset ${day} ${time} ${zoneName(timeZone)}`;
  }
  // An older connector sends only Flow's own words: shown on a 24-hour clock in the PC's time.
  if (!item.refresh) return '';
  return (item.refreshKind === 'date' ? 'reset ' : 'reset harian ') + clock24(item.refresh);
}

export const scanReasonNames: Record<string, string> = {
  needs_login: 'belum login Google di jendela ini',
  no_project: 'belum ada proyek Flow di akun ini — pindai ulang membuat proyek kosong gratis lalu membaca kredit',
  credits_not_shown: 'kredit belum terbaca (Flow tidak menampilkan saldo)',
  project_open_failed: 'proyek Flow tidak bisa dibuka untuk membaca kredit',
  no_account_button: 'tombol akun Flow tidak ditemukan (halaman belum siap)',
  chrome_unreachable: 'Chrome connector tidak menjawab',
  age_restricted: 'perlu verifikasi umur di Google',
  scan_timeout: 'pindai timeout di akun ini (Flow/Chrome tidak menjawab)',
  scan_cancelled: 'pindai dibatalkan',
  scan_failed: 'pindai gagal (Flow/Chrome tidak menjawab)',
  no_flow_tab: 'tab Flow tidak terbuka di jendela ini',
  resource_held: 'pindai ditunda: mesin ditahan penjaga sumber daya, dicoba lagi otomatis',
  swap_only_held: 'swap penuh: hanya saldo akun aktif yang dibaca, akun lain menunggu mesin longgar',
  rendering: 'pindai ditunda: sedang merender, dicoba lagi otomatis',
  posting: 'pindai ditunda: sedang memposting, dicoba lagi otomatis',
  controlling: 'pindai ditunda: jendela sedang dipakai lewat Layar connector',
  maintenance: 'pindai ditunda: perawatan connector berjalan',
  scanning: 'pindai sedang berjalan',
  refresh_throttled: 'pindai ditunda sebentar, dicoba lagi otomatis',
};
export function creditsReadText(item: FlowAccount) {
  if (!item.creditsReadAt) return typeof item.credits === 'number' ? 'waktu baca saldo tidak tercatat' : '';
  const at = new Date(item.creditsReadAt);
  if (Number.isNaN(at.getTime())) return '';
  return 'saldo dibaca ' + at.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB';
}
export const SCAN_STALE_MS = 75_000;
export function scanProgressText(progress: ScanProgress | null | undefined, now = Date.now()) {
  if (!progress) return '';
  const stale = progress.state === 'scanning' && progress.updatedAt && now - Date.parse(progress.updatedAt) > SCAN_STALE_MS;
  if (stale) return 'Pindai timeout: tidak ada progres akun baru; batalkan lalu pindai ulang.';
  if (progress.state === 'scanning') return `Memindai akun Flow: ${progress.done ?? 0} akun selesai${progress.currentAccount ? ' · sekarang ' + progress.currentAccount : progress.currentAuthUser != null ? ' · akun /u/' + progress.currentAuthUser : ''}`;
  if (progress.state === 'timeout') return 'Pindai timeout' + (progress.currentAccount ? ' di ' + progress.currentAccount : '') + '; saldo lama tidak dianggap live. Pindai ulang.';
  if (progress.state === 'cancelled') return 'Pindai dibatalkan; saldo lama tidak dianggap live.';
  if (progress.state === 'failed') return 'Pindai gagal' + (progress.reason ? ': ' + (scanReasonNames[progress.reason] ?? progress.reason) : '') + '.';
  return `Pindai selesai: ${progress.done ?? 0} akun.`;
}
export function scanIsStale(progress: ScanProgress | null | undefined, now = Date.now()) {
  return !!progress && progress.state === 'scanning' && !!progress.updatedAt && now - Date.parse(progress.updatedAt) > SCAN_STALE_MS;
}
/** Auto-scan cadence in owner words, per machine. */
export function autoScanText(autoScan?: AutoScan | null, now = Date.now()) {
  if (!autoScan?.state) return '';
  const clock = (value?: string | null) => value ? new Date(value).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' : '';
  const every = autoScan.everyMs ? Math.round(autoScan.everyMs / 60_000) : 5;
  if (autoScan.state === 'scanning') return `memindai akun Flow sekarang (otomatis tiap ${every} menit)`;
  if (autoScan.state === 'deferred')
    return (scanReasonNames[autoScan.reason ?? ''] ?? 'pindai akun Flow ditunda, dicoba lagi otomatis') +
      (autoScan.nextAt ? ` · coba lagi ${clock(autoScan.nextAt)}` : '');
  if (autoScan.state === 'active-only')
    return scanReasonNames.swap_only_held + (autoScan.nextAt ? ` · pindai penuh berikutnya ${clock(autoScan.nextAt)}` : '');
  const oldest = autoScan.oldestBalanceReadAt ? Date.parse(autoScan.oldestBalanceReadAt) : NaN;
  const staleNote = Number.isFinite(oldest) && now - oldest > 10 * 60_000
    ? ` · saldo tertua dibaca ${clock(autoScan.oldestBalanceReadAt)}` : '';
  const ramProof = autoScan.batchSize ? ` · hemat RAM: akun aktif + ${autoScan.batchSize} bergilir, jeda ${Math.round((autoScan.paceMs ?? 3000) / 1000)} dtk${autoScan.totalMemGb ? ` (RAM ${autoScan.totalMemGb} GB)` : ''}, klik profil dulu` : '';
  return `pindai akun Flow otomatis tiap ${every} menit` + ramProof +
    (autoScan.lastAt ? ` · terakhir ${clock(autoScan.lastAt)}` : '') +
    (autoScan.nextAt ? ` · berikutnya ${clock(autoScan.nextAt)}` : '') + staleNote;
}
// Every Google account the connector found in its Flow windows, with its balance and what is wrong with it, if anything.
export type FlowAccountView = { window: string; machine?: string; stale?: boolean; account: string; credits: number | null; active: boolean; reset: string; note: string; readAt?: string; readAtMs?: number };
export function flowAccountsOf(status: FlowStatus | undefined): FlowAccountView[] {
  const views: FlowAccountView[] = (status?.profiles ?? []).flatMap(profile => {
    // A window nobody is signed in to yet still shows, so it is clear a sign-in is waiting there.
    if (!profile.accounts?.length && !profile.account && ['NEEDS_LOGIN', 'NO_ACCOUNT_BUTTON', 'DISCONNECTED'].includes(profile.status))
      return [{ window: profile.id, machine: profile.machine, stale: profile.fresh === false, account: profile.id, credits: null, active: false, reset: '', readAt: '', readAtMs: undefined,
        note: (profile.fresh === false ? 'laporan mesin basi · ' : '') + (scanReasonNames[profile.scanReason ?? ''] ?? (profile.status === 'NEEDS_LOGIN' ? 'perlu login Google di jendela Chrome (VNC)' : 'jendela Flow belum siap')) }];
    const list = profile.accounts?.length ? profile.accounts : profile.account ? [{ account: profile.account, credits: profile.credits, scanState: profile.scanState, scanReason: profile.scanReason }] : [];
    return list.map((item: FlowAccount) => ({ window: profile.id, machine: profile.machine, stale: profile.fresh === false, account: item.account ?? profile.id, credits: typeof item.credits === 'number' ? item.credits : null,
      reset: resetText(item), readAt: creditsReadText(item), readAtMs: item.creditsReadAt ? Date.parse(item.creditsReadAt) : undefined,
      active: item.account === profile.account,
      note: [profile.fresh === false ? 'laporan mesin basi' : '',
        item.gate === 'AGE_RESTRICTED' ? problemNames.account_age_restricted
        : item.resting || (item.restingUntil && item.restingUntil > Date.now())
          ? 'istirahat sampai ' + new Date(item.restingUntil ?? Date.now()).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' + (item.problem ? ' (' + (problemNames[item.problem] ?? item.problem) + ')' : '')
        : item.problem ? (problemNames[item.problem] ?? item.problem)
        : item.scanState && item.scanState !== 'ready' ? (scanReasonNames[item.scanReason ?? ''] ?? 'kredit belum terbaca')
        : item.creditsReadAt && Date.now() - Date.parse(item.creditsReadAt) > 10 * 60_000 ? 'saldo belum segar; pindai otomatis tiap 5 menit' : '']
        .filter(Boolean).join(' · ') }));
  });
  // One row per account: the same Google account signed in on the VPS and
  // remembered by a stale machine (or two windows) is ONE account. The
  // fresh machine's row wins, then the newest balance read, then the
  // active window — the stale duplicate used to sit under the live row
  // with an old balance (2026-12-18 panel).
  const byAccount = new Map<string, FlowAccountView>();
  // Same winner order as lib/flow-credit-summary, so the row shown here is
  // the report the counts used: fresh machine, then a balance read fresh
  // (<=20 min), then the newest read, then the active window.
  const freshRead = (view: FlowAccountView) => view.credits !== null &&
    view.readAtMs !== undefined && Math.abs(Date.now() - view.readAtMs) <= 20 * 60_000;
  for (const view of views) {
    const key = view.account.toLowerCase();
    const seen = byAccount.get(key);
    if (!seen) { byAccount.set(key, view); continue; }
    const better = (a: FlowAccountView, b: FlowAccountView) =>
      (!a.stale && !!b.stale) ||
      (!!a.stale === !!b.stale && freshRead(a) && !freshRead(b)) ||
      (!!a.stale === !!b.stale && freshRead(a) === freshRead(b) && (a.readAtMs ?? 0) > (b.readAtMs ?? 0)) ||
      (!!a.stale === !!b.stale && freshRead(a) === freshRead(b) && (a.readAtMs ?? 0) === (b.readAtMs ?? 0) && a.active && !b.active);
    if (better(view, seen)) byAccount.set(key, view);
  }
  return [...byAccount.values()];
}
// Siap render requires the ACTIVE account's balance actually read recently.
export function profileFlowReady(profile: NonNullable<FlowStatus['profiles']>[number], now = Date.now()) {
  // Mirror the server's flowReadyOf: a window just reopened reports
  // OPEN/UNKNOWN while its active balance was already read fresh; only a
  // dead/signed-out window is not ready (2026-12-18 chip said "Flow belum
  // siap" while CCTV said "siap merender" for the same window).
  if (['DISCONNECTED', 'NEEDS_LOGIN', 'NO_ACCOUNT_BUTTON'].includes(profile.status)) return false;
  const pool = [...(profile.accounts ?? []), { credits: profile.credits, creditsReadAt: (profile as { creditsReadAt?: string }).creditsReadAt, scanState: profile.scanState }];
  return pool.some(item => typeof item.credits === 'number' && item.credits > 0 && !!item.creditsReadAt &&
    Math.abs(now - Date.parse(item.creditsReadAt)) <= 20 * 60_000 &&
    (!item.scanState || item.scanState === 'ready' || item.scanState === 'scanning') && !item.problem && !item.gate && !item.resting);
}

export function pcStateOf(status: FlowStatus | undefined): PcState {
  if (!status) return 'wait';
  if (status.code === 'flow_host_unavailable') return 'off';
  const worker = status.worker;
  // An urgent production blocker (Flow VPS broken, render/post stopped)
  // must never sit under a green "Connector siap" chip, even while another
  // machine is busy or one profile happens to be ready (audit 2026-12-18).
  if ((status.health ?? []).some(item => item.level === 'urgent' && !item.report)) return 'warn';
  if ((status.queue ?? []).some(item => item.state === 'post_failed' || (item.state === 'failed' && item.retry))) return 'warn';
  // A render that failed and is being retried automatically is not green
  // either; the chip label says it is recovering by itself.
  if ((status.queue ?? []).some(item => item.state === 'failed' &&
    ['render_failed', 'flow_render_failed', 'flow_queue_failed', 'flow_result_mismatch', 'flow_file_missing', 'flow_file_empty', 'flow_render_timeout', 'flow_page_changed'].includes(failCode(item.reason)))) return 'warn';
  if (worker?.busy) return 'busy';
  if (status.resources?.held || status.machines?.some(item => item.fresh && item.resources?.held)) return 'warn';
  if (worker && (!worker.running || !worker.configured || !worker.renderer)) return 'warn';
  if (status.profiles && !status.profiles.some(item => item.fresh !== false && profileFlowReady(item))) return 'warn';
  // Videos waiting on storyboard/QC/credits/priority: the machine may be
  // healthy, but "PC siap" would lie — it cannot take the next job yet.
  if ((status.queue ?? []).some(item => queueWaitReason(item) || (item.state === 'ready' && ['schedule_retry', 'schedule_unavailable'].includes(item.reason ?? '')))) return 'queue';
  return 'ok';
}
export type Capability = { key: string; label: string; tone: 'ok' | 'warn' | 'bad'; text: string };
/** Readiness per capability, never one green for everything: connector
 * alive != Flow ready != credit read != TikTok scheduled (audit 2026-12-18). */
export function capabilitySummary(status: FlowStatus | undefined, now = Date.now()): Capability[] {
  if (!status) return [{ key: 'connector', label: 'Connector', tone: 'warn', text: 'memeriksa…' }];
  const fresh = freshMachinesOf(status);
  const readyProfiles = (status.profiles ?? []).filter(item => item.fresh !== false && profileFlowReady(item, now));
  // One shared predicate (lib/flow-credit-summary): deduped per account,
  // fresh-machine only, fresh-read balance only, ready = credit > 0 and
  // not resting/problem/age-gated. Beranda, CCTV and Settings all count
  // through it, so their numbers cannot disagree (audit 2026-12-19).
  const summary = flowCreditSummary(status.profiles, now);
  const accounts = summary.accounts;
  const readyCredit = summary.readyCredit;
  const restingCredit = summary.blockedCredit;
  const unread = summary.unread;
  const zeroCredit = summary.zeroCredit;
  const queue = status.queue ?? [];
  const scheduledNative = queue.filter(item => item.reason === 'tiktok_scheduled').length;
  const scheduleProblem = queue.filter(item => item.state === 'ready' && ['schedule_retry', 'schedule_unavailable'].includes(item.reason ?? '')).length;
  const urgent = (status.health ?? []).filter(item => item.level === 'urgent' && !item.report).length;
  return [
    { key: 'connector', label: 'Connector', tone: status.code === 'flow_host_unavailable' || !fresh.length ? 'bad' : 'ok',
      text: fresh.length ? `${fresh.length} mesin melapor segar` : 'tidak ada mesin melapor segar' },
    { key: 'flow', label: 'Google Flow', tone: readyProfiles.length ? 'ok' : 'bad',
      text: readyProfiles.length ? 'siap merender' : 'belum siap (proyek/saldo akun aktif belum terbaca)' },
    { key: 'credit', label: 'Kredit Flow', tone: readyCredit && !unread && !restingCredit && !zeroCredit ? 'ok' : readyCredit ? 'warn' : 'bad',
      text: accounts.length ? `${readyCredit} akun siap render${restingCredit ? ` · ${restingCredit} punya kredit tapi istirahat/bermasalah` : ''}${zeroCredit ? ` · ${zeroCredit} saldo habis` : ''}${unread ? ` · ${unread} belum terbaca` : ''}` : 'belum ada akun terbaca' },
    { key: 'schedule', label: 'Jadwal TikTok', tone: scheduleProblem ? 'warn' : 'ok',
      text: scheduleProblem ? `${scheduleProblem} video belum terjadwal di TikTok, dicoba lagi otomatis` : scheduledNative ? `${scheduledNative} video terjadwal di TikTok` : 'belum ada yang perlu dijadwalkan' },
    ...(() => { const machines = (status.machines ?? []).filter(machine => machine.fresh !== false); const watches = machines
        .flatMap(machine => (machine.uiWatch?.windows ?? []) as Array<{ flow?: { at?: string; changedAt?: string | null } | null; tiktok?: { at?: string; changedAt?: string | null } | null }>);
      const heartbeats = machines.map(machine => machine.uiWatch?.heartbeat).filter(Boolean) as Array<{ at?: string; state?: string; reason?: string | null }>;
      if (!watches.length && !heartbeats.length) return [];
      const last = Math.max(0, ...watches.flatMap(w => [Date.parse(w.flow?.at ?? ''), Date.parse(w.tiktok?.at ?? '')]).filter(Number.isFinite),
        ...heartbeats.map(h => Date.parse(h.at ?? '')).filter(Number.isFinite));
      const deferred = heartbeats.find(h => h.state === 'deferred');
      const changed = watches.some(w => [w.flow?.changedAt, w.tiktok?.changedAt].some(at => at && Date.now() - Date.parse(at) < 3_600_000));
      const stale = !last || Date.now() - last > 180_000;
      return [{ key: 'uiwatch', label: 'Tampilan TikTok/Flow', tone: stale ? 'warn' as const : 'ok' as const,
        text: stale ? 'pemantauan tiap menit belum melapor segar' : deferred ? `pemantauan tiap menit melapor segar, ditunda saat ${deferred.reason ?? 'mesin sibuk'} (halaman tidak disentuh)` : changed ? 'perubahan tampilan terdeteksi <1 jam lalu, adaptasi otomatis jalan' : 'dipantau tiap menit, belum ada perubahan tampilan' }];
    })(),
    ...(urgent ? [{ key: 'health', label: 'Produksi', tone: 'bad' as const, text: `${urgent} hal perlu tindakan (lihat peringatan di atas)` }] : []),
  ];
}
/** Machines whose screen may be linked: screen present AND report fresh.
 * Unknown freshness (fresh undefined, e.g. an older status payload) is not
 * fresh and never gets a link (review PR #59, Sedang 6). The status payload
 * must carry fresh + reportedAt per machine. */
/** Machines reporting fresh right now. While any machine is fresh (e.g. the
 * VPS with the PC off) production runs there: the owner is never told to
 * switch the PC on, and the real blocker on the fresh machine is named. */
export function freshMachinesOf(status: FlowStatus | undefined) {
  return (status?.machines ?? []).filter(item => item.fresh === true);
}
export function warnReasonText(status: FlowStatus | undefined): string {
  const fresh = freshMachinesOf(status);
  const held = fresh.find(item => item.resources?.held);
  if (held) return `Mesin ${held.machine} laporan segar, tetapi pekerjaan baru ditahan: ${held.resources?.reason ?? 'sumber daya mesin menipis'}. Antrean dicoba lagi otomatis begitu mesin longgar — PC tidak perlu dinyalakan.`;
  if (status?.resources?.held) return `Pekerjaan baru ditahan: ${status.resources.reason ?? 'sumber daya mesin menipis'}. Antrean dicoba lagi otomatis — PC tidak perlu dinyalakan.`;
  const worker = status?.worker;
  if (worker && !worker.configured) return 'Connector belum tersambung ke Asiko; pasang ulang connector di mesin itu.';
  if (worker && !worker.renderer) return 'Renderer Flow belum diatur di mesin connector yang segar.';
  const names = fresh.map(item => item.machine).join(', ');
  const where = names ? `Mesin ${names} laporan segar dan mengambil antrean otomatis (PC mati tidak masalah). ` : '';
  const dead = (status?.profiles ?? []).find(item => item.status === 'DISCONNECTED');
  if (dead) {
    const reasons: Record<string, string> = {
      display_unavailable: 'layar virtual (Xvfb/X server) tidak tersedia',
      profile_locked: 'profil Chrome terkunci proses lama',
      sandbox_blocked: 'sandbox Chrome diblokir sistem',
      chrome_killed: 'Chrome dimatikan sistem (kemungkinan RAM/swap habis)',
      chrome_exited: 'proses Chrome berhenti sendiri',
      chrome_not_started: 'Chrome gagal mulai',
      chrome_not_found: 'Chrome tidak ditemukan di mesin connector',
      resource_held: 'mesin ditahan penjaga sumber daya',
      chrome_unreachable: 'Chrome tidak menjawab',
    };
    const why = reasons[dead.chromeDeadReason ?? ''] ?? reasons.chrome_unreachable;
    const retry = typeof dead.chromeReopenNextAt === 'number' && dead.chromeReopenNextAt > Date.now()
      ? ` Percobaan otomatis berikutnya ${new Date(dead.chromeReopenNextAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB.` : '';
    return where + `Jendela Chrome Flow mati (${why}). Watchdog connector membuka lagi otomatis dan saldo dibaca ulang; tombol “Buka Chrome/Flow” di Layar connector hanya untuk membuka sekarang.${retry}`;
  }
  return where + 'Saldo akun Flow aktif belum terbaca segar: pindai akun berjalan otomatis, antrean jalan begitu saldo terbaca.';
}
export function screenLinkMachines(status: FlowStatus | undefined) {
  return (status?.machines ?? []).filter(item => item.screen === true && item.fresh === true);
}
export function machineAgeText(reportedAt?: number, now = Date.now()) {
  if (typeof reportedAt !== 'number' || !Number.isFinite(reportedAt)) return '';
  const minutes = Math.max(0, Math.round((now - reportedAt) / 60_000));
  if (minutes < 2) return 'baru saja';
  if (minutes < 90) return `${minutes} menit lalu`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} jam lalu`;
  return `${Math.round(hours / 24)} hari lalu`;
}
/** A machine silent for over a week is retired/renamed, not "stale": it is
 * labelled as an old machine and kept out of readiness counts. */
export function machineRetired(item: { fresh?: boolean; reportedAt?: number }, now = Date.now()) {
  return item.fresh === false && typeof item.reportedAt === 'number' && now - item.reportedAt > 7 * 86_400_000;
}
export function machineFreshnessText(item: { fresh?: boolean; reportedAt?: number }, now = Date.now()) {
  if (item.fresh === true) return 'laporan segar';
  const age = machineAgeText(item.reportedAt, now);
  if (machineRetired(item, now)) return `mesin lama, terakhir melapor ${age} (mungkin sudah tidak dipakai)`;
  if (item.fresh === false) return age ? `laporan basi (${age})` : 'laporan basi';
  return 'kesegaran laporan tidak diketahui';
}
export function machineVersionText(item: { version?: string; release?: number; briefVersion?: string; machine?: string }) {
  const state = briefStateOf({ briefVersion: item.briefVersion, release: item.release });
  const hint = state === 'outdated'
    ? (/^(VM-|vps)/i.test(item.machine ?? '') ? ' · diperbarui otomatis' : ' · PC Windows: salin perintah update connector PC di panel Versi & pembaruan di bawah')
    : '';
  return `versi ${item.release ?? 'tidak tercatat'} · ${briefStateText(state)}${hint}`;
}
export function renderProvenanceText(item: QueueItem) {
  const render = item.render;
  if (!render) return 'Provenance render tidak tercatat (video lama/connector lama); tidak bisa diklaim memakai brief terbaru.';
  const when = render.renderedAt ? new Date(render.renderedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' : 'waktu tidak tercatat';
  const state = briefStateOf({ briefVersion: render.briefVersion, release: render.release });
  return `Dirender ${when} · mesin ${render.machine ?? 'tidak tercatat'} · connector rilis ${render.release ?? 'tidak tercatat'}${render.hash ? ` · hash ${render.hash}` : ''} · brief ${render.briefVersion ?? 'tidak tercatat'} (${briefStateText(state)}).`;
}
const chipText: Record<PcState, string> = { wait: 'Memeriksa connector…', off: 'Connector mati', warn: 'Flow belum siap', busy: 'Merender video', ok: 'Connector siap', queue: 'Antrean tertahan' };
/** Why a queued video cannot be taken by a ready machine yet, in plain words. */
export function queueWaitReason(item: QueueItem): string | null {
  const reason = item.reason ?? '';
  // Ready videos waiting on TikTok scheduling are waiting work, not done:
  // without this the panel said "0 antre" while 3 videos waited (2026-12-18).
  if (item.state === 'ready' && reason === 'schedule_retry') return 'menunggu penjadwalan TikTok dicoba lagi otomatis';
  if (item.state === 'ready' && reason === 'schedule_unavailable') return 'menunggu posting tepat pada jamnya (penjadwalan TikTok belum berhasil)';
  if (reason.startsWith('storyboard_')) return 'menunggu storyboard/QC scene';
  if (['insufficient_credits', 'no_profile'].includes(failCode(reason))) return 'menunggu saldo kredit Flow';
  if (reason === 'higher_priority_machine_available') return 'menunggu mesin prioritas (PC)';
  if (reason === 'active_flow_slot_on_other_machine' || reason.startsWith('active_flow_slot_')) return 'menunggu akun Flow aktif di mesinnya';
  if (item.state === 'queued' && reason) return 'menunggu ' + failName(reason).toLowerCase();
  return null;
}
export function chipLabelOf(status: FlowStatus | undefined): string {
  const state = pcStateOf(status);
  if (state === 'warn') {
    // "Flow belum siap" only when Flow really is not ready: a failed render
    // or an urgent blocker under a ready Flow must say so, not blame Flow
    // (2026-12-18: chip "Flow belum siap", CCTV "Google Flow: siap merender").
    const queue = status?.queue ?? [];
    if (queue.some(item => item.state === 'failed' && item.retry)) return 'Render gagal — perlu tindakan';
    if (queue.some(item => item.state === 'failed')) return 'Render gagal, dicoba lagi otomatis';
    if ((status?.profiles ?? []).some(item => item.fresh !== false && profileFlowReady(item))) {
      if ((status?.machines ?? []).some(item => item.fresh && item.resources?.held)) return 'Mesin ditahan sumber daya';
      return 'Produksi perlu tindakan';
    }
    return chipText.warn;
  }
  if (state !== 'queue') return chipText[state];
  const waiting = (status?.queue ?? []).find(item => queueWaitReason(item));
  const why = waiting ? queueWaitReason(waiting) : null;
  return why ? 'Antrean ' + why : chipText.queue;
}

// A short label for one upcoming video: made, being made, waiting for the PC, or why it is not queued.
// The soonest moment any Flow account refills, as "07:52 WIB" (today) or "besok 07:52 WIB", in the viewer's zone.
export function nextRefill(status: FlowStatus | undefined, now = new Date()) {
  const times = (status?.profiles ?? []).flatMap(profile => profile.accounts ?? []).map(item => Date.parse(item.refreshAt ?? ''))
    .filter(time => Number.isFinite(time) && time > now.getTime()).sort((a, b) => a - b);
  if (!times.length) return '';
  const at = new Date(times[0]);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(at);
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone });
  return `${day(at) === day(now) ? '' : 'besok '}${time} ${zoneName(timeZone)}`.trim();
}

// Failures before Flow spent anything are retried by themselves: shown as waiting, not as an error.
const waitingFor: Record<string, string> = { no_profile: 'Menunggu kredit Flow', insufficient_credits: 'Menunggu kredit Flow', flow_balance_wait: 'Menunggu saldo kredit Flow terbaca/terisi', flow_not_ready: 'Menunggu Flow siap (login/proyek)',
  flow_unreachable: 'Menunggu Chrome Flow menjawab (dicoba lagi otomatis)',
  flow_ui_changed: 'Tertunda: tampilan Google Flow berubah (kredit tidak terpakai, dicoba lagi otomatis tiap beberapa menit)',
  flow_usage_limit: 'Tertunda: akun Flow mencapai batas pemakaian Google (kredit tidak terpakai, dicoba di akun lain otomatis)',
  render_failed: 'Render gagal di Flow; dicoba lagi otomatis tanpa menunggu pemilik',
  flow_render_failed: 'Scene gagal dibuat Flow; dicoba lagi otomatis tanpa menunggu pemilik',
  flow_queue_failed: 'Flow tidak menerima antrean scene; dicoba lagi otomatis',
  flow_result_mismatch: 'Hasil Flow tidak lengkap; dicoba lagi otomatis',
  flow_file_missing: 'File hasil Flow tidak ditemukan; dicoba lagi otomatis',
  flow_file_empty: 'File hasil Flow kosong; dicoba lagi otomatis',
  chrome_not_started: 'Chrome connector gagal mulai; watchdog membuka lagi otomatis',
  chrome_not_found: 'Chrome tidak ditemukan di mesin connector; dicoba lagi otomatis',
  resource_held: 'Mesin ditahan penjaga sumber daya; dicoba lagi otomatis begitu longgar',
  disk_free_low: 'Ruang disk mesin connector hampir habis; ditahan sampai longgar' };
const wibTime = (iso: string) => new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB';
/** Why an auto-retry has not moved yet, in owner words: backoff until
 * nextAt, airtime at nextAt, or due+backoff passed and waiting for a
 * connector to claim it since sinceAt. Never a bare "percobaan 0". */
export function autoRetryWaitingText(item: QueueItem | undefined): string {
  const retry = item?.autoRetry;
  if (!retry || retry.owner) return '';
  if (retry.waiting === 'backoff' && retry.nextAt) return ' · berikutnya ' + wibTime(new Date(retry.nextAt).toISOString());
  if (retry.waiting === 'due' && retry.nextAt) return ' · diposting pada jam tayang ' + wibTime(new Date(retry.nextAt).toISOString());
  if (retry.waiting === 'connector') return ' · menunggu connector mengambil postingnya' +
    (retry.sinceAt ? ' (seharusnya sudah jalan sejak ' + wibTime(new Date(retry.sinceAt).toISOString()) + ')' : '');
  return retry.nextAt && retry.nextAt > Date.now() ? ' · berikutnya ' + wibTime(new Date(retry.nextAt).toISOString()) : '';
}
/** Posting proof recorded at upload: AI label + content checks were read
 * back ON in TikTok Studio, and when TikTok took the schedule. */
export function proofText(item: QueueItem | undefined): string {
  const proof = item?.proof;
  if (!proof) return '';
  const parts = [proof.proofAt && proof.url ? 'bukti link TikTok terverifikasi dibuka' : '',
    proof.accountAt ? 'akun cocok' + (proof.account ? ' ' + proof.account : '') : '',
    proof.captionAt ? 'caption cocok' : '', proof.productAt ? 'keranjang kuning terpasang' : '',
    proof.aiLabelAt ? 'label AI aktif' : '', proof.contentCheckAt ? 'pengecekan konten aktif' : '', proof.coverAt ? 'cover terpasang' : '',
    proof.handedAt ? 'diserahkan ke jadwal TikTok ' + wibTime(new Date(proof.handedAt).toISOString()) : ''].filter(Boolean);
  return parts.length ? ' · ' + parts.join(' · ') : '';
}
/** Clickable opened-video proof; a status label alone is never proof. */
export function ProofLink({ item }: { item: QueueItem | undefined }) {
  const proof = item?.proof;
  if (proof?.url && proof.proofAt)
    return <p className="compact-help">Bukti TikTok: <a href={proof.url} target="_blank" rel="noopener noreferrer">Buka video ↗</a>
      {proof.account ? ' · ' + proof.account : ''}{proof.captionAt ? ' · caption cocok' : ''}{proof.productAt ? ' · keranjang kuning' : ''}
      {proof.aiLabelAt ? ' · label AI' : ''}{proof.contentCheckAt ? ' · pengecekan konten' : ''}</p>;
  if (item?.reason === 'proof_pending' || item?.state === 'posted')
    return <p className="compact-help" data-tone="warn">Bukti link TikTok belum terverifikasi — Asiko membuka video di TikTok dan mencocokkan akun, caption, keranjang kuning, dan label AI otomatis; tidak diposting ulang.</p>;
  return null;
}
export function queueLabel(item: QueueItem | undefined, pc: PcState, refill = '') {
  if (!item) return undefined;
  if (item.state === 'failed' && !item.retry && waitingFor[failCode(item.reason)]) {
    const credits = ['no_profile', 'insufficient_credits'].includes(failCode(item.reason));
    return { tone: 'warn', text: waitingFor[failCode(item.reason)] + (credits && refill ? ` · terisi ulang ${refill}` : '') };
  }
  // Handed to TikTok's own scheduler (lib/tiktok-direct-queue): it is in TikTok Studio, not in Asiko any more.
  if (item.reason === 'proof_pending') return { tone: 'warn', text: 'Bukti link TikTok belum terverifikasi · dibuka dan dicocokkan otomatis (akun, caption, keranjang kuning, label AI), tidak diposting ulang' + autoRetryWaitingText(item) };
  if (item.state === 'ready' && item.reason === 'tiktok_scheduled') return { tone: 'ok', text: 'Terjadwal di TikTok ' + wibTime(item.scheduledAt) + proofText(item) + ' · lihat di TikTok Studio › Postingan › Terjadwal' };
  if (item.state === 'ready' && item.reason === 'schedule_retry') return { tone: 'busy', text: 'Video siap · penjadwalan TikTok dicoba lagi otomatis' + (item.detail ? ' (' + item.detail + ')' : '') + autoRetryWaitingText(item) + ' · tayang tetap ' + wibTime(item.scheduledAt) + ' · label AI + pengecekan konten diverifikasi saat upload' };
  if (item.state === 'ready' && item.reason === 'schedule_unavailable') return { tone: 'warn', text: 'Video siap · penjadwalan TikTok belum berhasil sesudah dicoba otomatis' + (item.detail ? ' (' + item.detail + ')' : '') + '; tetap diposting tepat pada jamnya' };
  if (item.state === 'ready' && item.reason === 'qc_regenerated') return { tone: 'busy', text: 'QC sistem membuat ulang video · posting otomatis dilanjutkan' };
  if (item.state === 'skipped') return { tone: 'warn', text: 'Dilewati (terlewat): ' + postName(item.reason) };
  if (item.state === 'posted') return item.proof?.url && item.proof?.proofAt ? { tone: 'ok', text: 'Sudah diposting · bukti link TikTok terverifikasi' + proofText(item) } : { tone: 'warn', text: 'Bukti link TikTok belum terverifikasi' };
  if (item.state === 'posting' && item.reason === 'verifying_tiktok') return { tone: 'busy', text: 'Memeriksa TikTok Studio agar tidak dobel · percobaan ' + (item.autoRetry?.attempt ?? 1) + ' dari ' + (item.autoRetry?.budget ?? 6) };
  if (item.state === 'posting') {
    const mins = item.postingSince ? Math.max(0, Math.round((Date.now() - item.postingSince) / 60_000)) : null;
    return { tone: 'busy', text: 'Sedang diposting' +
      (mins !== null ? ' · sudah ' + mins + ' menit' : '') +
      (item.postingLeaseUntil ? ' · bila belum selesai, dicek ke TikTok otomatis sesudah ' + wibTime(new Date(item.postingLeaseUntil).toISOString()) : '') };
  }
  if (item.state === 'post_failed' && item.reason === 'qc_failed') return { tone: 'warn', text: 'Ditahan cek visual' + (item.detail ? ': ' + item.detail : '') + ' · tonton lalu setujui' };
  if (item.state === 'post_failed' && item.autoRetry && !item.autoRetry.owner)
    return { tone: 'warn', text: 'Belum tayang: ' + postName(item.reason) + (item.detail ? ' · ' + item.detail : '') + ' · dicoba lagi otomatis (percobaan ' + item.autoRetry.attempt + ' dari ' + item.autoRetry.budget + ')' + autoRetryWaitingText(item) };
  if (item.state === 'post_failed') return { tone: 'bad', text: 'Posting berhenti: ' + postName(item.reason) + (item.detail ? ' · ' + item.detail : '') + ' · perlu keputusanmu' };
  if (item.state === 'ready' && item.reason) return { tone: 'warn', text: 'Posting diulang sebentar lagi: ' + postName(item.reason) + (item.detail ? ' · ' + item.detail : '') };
  if (item.state === 'ready') return { tone: 'ok', text: 'Video siap · antre posting otomatis' + autoRetryWaitingText(item) + ' · label AI + pengecekan konten diverifikasi saat upload' };
  if (item.state === 'rendering') return { tone: 'busy', text: 'Sedang dirender' };
  // Rendering may start RENDER_AHEAD_MS before the post (a week); a post further away simply waits its turn.
  const renderFrom = Date.parse(item.scheduledAt) - RENDER_AHEAD_MS;
  if (item.state === 'queued' && renderFrom > Date.now()) return { tone: 'ok', text: 'Dirender mulai ' + new Date(renderFrom).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' };
  if ((item.reason ?? '').startsWith('storyboard_'))
    return { tone: 'warn', text: 'Menunggu storyboard/QC scene' + (item.detail ? ': ' + item.detail : '') + ' — render belum jalan, kredit video belum dipakai' };
  if (item.state === 'queued' && item.reason === 'higher_priority_machine_available')
    return { tone: 'warn', text: 'Menunggu mesin prioritas (PC) mengambil render; VPS fallback bila PC tidak siap' };
  if (item.state === 'queued') return pc === 'off' ? { tone: 'bad', text: 'Menunggu connector menyala' } : pc === 'warn' ? { tone: 'warn', text: 'Menunggu Flow siap' } : { tone: 'warn', text: 'Antre render' + (item.reason ? ': menunggu ' + failName(item.reason).toLowerCase() : '') };
  if (item.state === 'failed') return { tone: 'bad', text: 'Gagal: ' + failName(item.reason) + (item.retry ? ' · tekan “Coba lagi”' : '') };
  return { tone: 'warn', text: 'Belum diproduksi: ' + (waitNames[item.reason ?? ''] ?? queueWaitReason(item) ?? 'menunggu') };
}

// "Nyalakan connector" starts the connector on THIS Windows PC (an asiko-connector:// link set up by the installer).
// From a phone or another computer that link does nothing, so the owner is told what to switch on instead.
export function useWindowsPc() {
  const [windows, setWindows] = useState(false);
  useEffect(() => setWindows(/Windows/i.test(navigator.userAgent) && !/Mobile|Android|iPhone/i.test(navigator.userAgent)), []);
  return windows;
}
export function ConnectorStart({ onStart, className = 'btn btn-primary btn-small' }: { onStart?: () => void; className?: string }) {
  const windows = useWindowsPc();
  if (!windows) return <p className="compact-help">Nyalakan komputer yang terpasang Asiko Connector (PC Windows atau VPS). Bila PC menyala tapi connector belum jalan, buka Asiko di PC itu lalu tekan <b>Nyalakan connector</b>. Dari HP connector tidak bisa dinyalakan.</p>;
  return <a className={className} href="asiko-connector://start" onClick={onStart}><Power size={16}/> Nyalakan connector</a>;
}

// Briefs that will never be produced as they are, but can be moved onto the profile's TikTok account with one click.
export const fixable = (item: QueueItem) => item.state === 'not_queued' && ['tiktok_disconnected', 'no_production', 'no_tiktok'].includes(item.reason ?? '');
export async function fixQueued(draftIds: string[]) {
  for (const draftId of draftIds) {
    const response = await fetch('/api/production/schedule', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ draftId }) });
    if (!response.ok) { const value = await response.json().catch(() => ({})); throw new Error(value?.code ?? 'fix_failed'); }
  }
  // The stored workspace changed on the server: load it fresh.
  location.reload();
}

export type StatusIconKind = 'posting' | 'rendering' | 'storyboard' | 'queue' | 'ready' | 'failed' | 'vps' | 'pc' | 'ok' | 'off' | 'warn' | 'wait';
/** Icon that matches what is actually happening (never a generic PC/render
 * icon): posting, rendering, storyboard/QC, queue, ready, failed, or the
 * fresh machine doing the work (VPS vs PC). */
export function statusIconOf(status: FlowStatus | undefined): StatusIconKind {
  const queue = status?.queue ?? [];
  if (status?.worker?.posting || queue.some(item => item.state === 'posting')) return 'posting';
  if (queue.some(item => item.state === 'rendering')) return 'rendering';
  if (queue.some(item => (item.reason ?? '').startsWith('storyboard_'))) return 'storyboard';
  if (queue.some(item => item.state === 'post_failed' || item.state === 'failed')) return 'failed';
  const busy = (status?.machines ?? []).find(item => item.busy);
  if (busy) return /^(VM-|vps)/i.test(busy.machine) ? 'vps' : 'pc';
  const state = pcStateOf(status);
  if (state === 'busy') return 'rendering';
  if (state === 'queue') return 'queue';
  if (queue.some(item => item.state === 'ready')) return 'ready';
  return state;
}
export function queueIconOf(item: QueueItem | undefined): StatusIconKind {
  if (!item) return 'queue';
  if (item.state === 'posting') return 'posting';
  if (item.state === 'rendering') return 'rendering';
  if ((item.reason ?? '').startsWith('storyboard_')) return 'storyboard';
  if (item.state === 'post_failed' || item.state === 'failed') return 'failed';
  if (item.state === 'ready' || item.state === 'posted') return 'ready';
  return 'queue';
}
export function StatusIcon({ kind, size = 16 }: { kind: StatusIconKind; size?: number }) {
  const props = { size, 'aria-hidden': true, className: 'status-icon status-icon-' + kind } as const;
  switch (kind) {
    case 'posting': return <Send {...props}/>;
    case 'rendering': return <Clapperboard {...props}/>;
    case 'storyboard': return <Images {...props}/>;
    case 'queue': return <Hourglass {...props}/>;
    case 'ready': case 'ok': return <CheckCircle2 {...props}/>;
    case 'failed': case 'warn': return <TriangleAlert {...props}/>;
    case 'vps': return <Server {...props}/>;
    case 'pc': return <Monitor {...props}/>;
    case 'off': return <Power {...props}/>;
    default: return <LoaderCircle {...props}/>;
  }
}

// Explains what the PC/connector is doing and, when it is off, starts it with one click (the asiko-connector: link
// the installer registers on the PC). First time on a PC: "Pasang connector" downloads the one-file installer.
export function PcStatus({ status, titles, onStart }: { status: FlowStatus | undefined; titles: Record<string, string>; onStart: () => void }) {
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [install, setInstall] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const state = pcStateOf(status);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  useEffect(() => { if (state === 'ok' || state === 'busy') setStarted(false); }, [state]);
  // A notification ("Video ditahan", "Posting berhenti") opens the dashboard with ?pc=1: show this popup right away.
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.get('pc') !== '1') return;
    setOpen(true);
    url.searchParams.delete('pc');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }, []);

  const waiting = (status?.queue ?? []).filter(item => !['ready','posted','skipped'].includes(item.state));
  const skipped = (status?.queue ?? []).filter(item => item.state === 'skipped');
  const stopped = (status?.queue ?? []).filter(item => item.state === 'post_failed');
  // Videos held by the visual check wait for the owner: the chip says so until they are watched and approved.
  const heldCount = stopped.filter(item => item.reason === 'qc_failed').length;
  const worker = status?.worker;
  const heading = state === 'off' ? 'Connector belum menyala'
    : state === 'warn' ? (worker && !worker.configured ? 'Connector belum tersambung ke Asiko' : worker && !worker.renderer ? 'Renderer Flow belum diatur' : 'Google Flow belum siap')
    : state === 'busy' ? (worker?.posting ? 'Connector sedang memposting ke TikTok' : 'Connector sedang membuat video') : state === 'queue' ? chipLabelOf(status) : state === 'ok' ? 'Connector dan Google Flow siap' : 'Memeriksa connector…';
  const anyFresh = freshMachinesOf(status).length > 0;
  const text = state === 'off' ? 'Video hanya dibuat dan diposting selama Asiko Connector menyala (di PC Windows atau VPS).'
    : state === 'warn' ? warnReasonText(status)
    : state === 'busy' ? (worker?.posting ? 'Video diunggah lewat TikTok Studio di jendela Chrome connector. Jangan klik apa pun di jendela itu sampai selesai.' : 'Biarkan mesin connector menyala dan jangan klik apa pun di jendela Flow sampai selesai.')
    : state === 'queue' ? 'Mesin sehat, tetapi video berikutnya belum bisa diambil: ' + ((status?.queue ?? []).find(item => queueWaitReason(item))?.detail ?? queueWaitReason((status?.queue ?? []).find(item => queueWaitReason(item))!) ?? 'menunggu giliran') + '.'
    : 'Video terjadwal dibuat otomatis begitu masuk antrean, lalu diposting pada jamnya.';
  const start = () => { setStarted(true); onStart(); };

  return <div className="account-menu pc-menu" ref={box}>
    <button type="button" className="status-chip" data-state={state} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)}
      aria-label={`Status connector: ${worker?.posting ? 'Memposting ke TikTok' : chipLabelOf(status)}${heldCount ? `, ${heldCount} video menunggu persetujuan` : ''}. Ketuk untuk detail`}
      title={worker?.posting ? 'Memposting ke TikTok' : chipLabelOf(status)}><StatusIcon kind={statusIconOf(status)}/><span>{worker?.posting ? 'Memposting ke TikTok' : chipLabelOf(status)}</span>
      {heldCount > 0 && <b className="chip-badge" title={heldCount + ' video menunggu persetujuan'}>{heldCount}</b>}</button>
    {open && <div className="account-pop pc-pop" role="dialog" aria-label="Status PC dan connector">
      <button type="button" className="account-close" aria-label="Tutup" onClick={() => setOpen(false)}><X size={18}/></button>
      <p className="pc-pop-title" data-state={state}><StatusIcon kind={statusIconOf(status)}/>{heading}</p>
      <p className="compact-help">{text}</p>
      <div className="pc-pop-list pc-capabilities">{capabilitySummary(status).map(item => <p key={item.key}><span>{item.label}</span><small data-tone={item.tone === 'ok' ? 'ok' : 'bad'}>{item.text}</small></p>)}</div>
      {/* While everything is ready a past problem is not shown here: a failed video carries its own reason and button below. */}
      {worker?.lastError && state === 'warn' && <p className="compact-help pc-pop-error">Kendala terakhir: {worker.lastError.startsWith('posting: ') ? 'posting TikTok: ' + postName(worker.lastError.slice(9)) : failName(worker.lastError)}</p>}

      {(state === 'off' || (state === 'warn' && !anyFresh)) && <>
        <ConnectorStart className="btn btn-primary pc-pop-start" onStart={start}/>
        {started && <p className="compact-help">Bila browser bertanya “Buka Asiko Connector?”, pilih <b>Buka</b>. Status berubah dalam ±30 detik. Tidak terjadi apa-apa? Connector belum terpasang di PC ini: pasang dulu di bawah.</p>}
        <button type="button" className="text-link pc-pop-more" onClick={() => setInstall(value => !value)}>{install ? 'Tutup cara pasang' : 'Belum pernah memasang connector?'}</button>
        {install && <div className="pc-install">
          <WindowsInstall label="Unduh pemasang (sekali saja)"/>
          <ol>
            <li>Buka file <b>Pasang-Asiko-Connector.cmd</b> yang terunduh. Bila Chrome bertanya, pilih <b>Simpan</b>.</li>
            <li>Bila muncul “Windows melindungi PC Anda”, klik <b>Info selengkapnya</b> → <b>Tetap jalankan</b>.</li>
            <li>Tunggu sampai tertulis <b>Selesai</b>. Sesudah itu connector menyala sendiri setiap PC dinyalakan, dan tombol di atas bisa dipakai.</li>
          </ol>
          <VpsInstall/>
        </div>}
      </>}

      <ProductionCheck status={status}/>
      {(status?.machines?.length ?? 0) > 0 && <div className="pc-pop-list"><b>Mesin connector</b>
        {status!.machines!.filter(item => !machineRetired(item)).map(item => <p key={item.machine}><span>{item.machine} {item.screen && item.fresh && <RescanButton machine={item.machine} busy={item.busy} progress={item.scanProgress}/>}</span><small data-tone={item.renderer && item.flowReady ? (item.busy ? 'busy' : 'ok') : 'bad'}>{item.resources?.held ? 'pekerjaan baru ditahan: ' + (item.resources.reason ?? 'sumber daya mesin menipis') : item.busy ? 'sedang bekerja (render/storyboard/posting)' : item.renderer && item.flowReady ? 'siap merender (saldo akun aktif terbaca)' : item.renderer && item.profiles ? 'belum siap: saldo akun aktif belum terbaca / Flow belum siap' : 'belum bisa merender'} · {item.profiles} jendela Flow · {machineFreshnessText(item)} · {machineVersionText(item)}{machineUpdateText(item.update, item.release) ? ' · ' + machineUpdateText(item.update, item.release) : ''}{autoScanText(item.autoScan) ? ' · ' + autoScanText(item.autoScan) : ''}</small></p>)}
      </div>}
      {(status?.machines ?? []).some(item => machineRetired(item)) && <details className="pc-more"><summary>Mesin lama ({(status?.machines ?? []).filter(item => machineRetired(item)).length})</summary>
        {(status?.machines ?? []).filter(item => machineRetired(item)).map(item => <p key={item.machine} className="compact-help">{item.machine} · {machineFreshnessText(item)}</p>)}
      </details>}
      <VersionInfoPanel webVersion={status?.webVersion} connectorBundle={status?.connectorBundle} machines={status?.machines}/>
      {/* The connector's Chrome window, live: a render's progress, and signing in to another Flow account there. */}
      {screenLinkMachines(status).length > 0 && <div className="pc-pop-screens">
        {screenLinkMachines(status).map(item => <Link key={item.machine} href={'/dashboard/layar?machine=' + encodeURIComponent(item.machine)} className="btn btn-outline btn-small" onClick={() => setOpen(false)}>
          <Monitor size={15}/> {item.busy ? 'Lihat progres render' : 'Lihat layar (login Flow / TikTok)'}{(status?.machines?.length ?? 0) > 1 ? ' · ' + item.machine : ''}</Link>)}
      </div>}
      {(status?.machines ?? []).some(item => item.screen) && screenLinkMachines(status).length === 0 &&
        <p className="compact-help">Layar connector tidak dibuka: laporan mesin {(status?.machines ?? []).filter(item => item.screen).map(item => `${item.machine} (${machineFreshnessText(item)})`).join(', ')}. Tunggu connector melapor segar.</p>}
      {status?.autopilot?.lastRun && <div className="pc-pop-list"><b>Autopilot</b>
        <p><span>{status.autopilot.lastCreatedAt ? 'Terakhir menulis konten ' + new Date(status.autopilot.lastCreatedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' }) + ' WIB' : 'Belum ada konten baru yang perlu ditulis'}</span><small>{status.autopilot.created} konten sejak server menyala</small></p>
        {Object.entries(status.autopilot.problems ?? {}).map(([accountId, code]) => { const diagnostic = status.autopilot?.diagnostics?.[accountId]; return <p key={accountId}><span>{diagnostic?.profiles?.[0] ?? 'Profil bisnis'}{diagnostic?.account ? ` (${diagnostic.account})` : ''}</span><small data-tone="bad">{diagnostic?.detail ?? autopilotProblems[code] ?? code}</small></p>; })}
      </div>}
      {flowAccountsOf(status).length > 0 && <div className="pc-pop-list"><b>Akun Flow (terdeteksi otomatis)</b>
        {flowAccountsOf(status).map(item => <p key={item.window + item.account}><span>{item.account}</span><small data-tone={item.note ? 'bad' : undefined}>{item.machine ? item.machine + ' · ' : item.window.includes('/') ? item.window.split('/')[0] + ' · ' : ''}{item.credits !== null ? item.credits + ' kredit' : 'kredit belum terbaca'}{item.note ? ' · ' + item.note : ''}{item.readAt ? ' · ' + item.readAt : ''}{item.reset ? ' · ' + item.reset : ''}{item.active ? ' · aktif' : ''}</small></p>)}
      </div>}
      {waiting.some(fixable) && <FixButton ids={waiting.filter(fixable).map(item => item.draftId)}/>}
      {heldCount > 0 && <p className="pc-pop-title pc-held-title" data-state="warn"><i/>{heldCount} video menunggu persetujuan Anda</p>}
      {stopped.filter(item => item.reason === 'qc_failed').slice(0, 3).map(item => <div key={'held-' + item.draftId} className="pc-held">
        <a className="text-link" href={'/api/integrations/tiktok/schedule?preview=' + encodeURIComponent(item.draftId)} target="_blank" rel="noreferrer">Tonton video: {titles[item.draftId] ?? item.title ?? 'video'}</a>
        {item.detail && <p className="compact-help">{item.detail}</p>}<p className="compact-help">{renderProvenanceText(item)}</p>
        <div className="pc-held-actions"><RetryButton id={item.draftId} title={titles[item.draftId] ?? item.title ?? 'video'} approve/><RetryButton id={item.draftId} title={titles[item.draftId] ?? item.title ?? 'video'} regenerate/></div>
      </div>)}
      {stopped.filter(item => item.reason !== 'qc_failed').slice(0, 3).map(item => <RetryButton key={'post-' + item.draftId} id={item.draftId} title={titles[item.draftId] ?? item.title ?? 'video'} post/>)}
      {skipped.length > 0 && <div className="pc-pop-list"><b>Dilewati (terlewat)</b>
        {skipped.slice(0, 5).map(item => <div key={'skip-' + item.draftId} className="pc-pop-item"><p><span>{titles[item.draftId] ?? item.title ?? 'Video'}</span><small>{new Date(item.scheduledAt).toLocaleString('id-ID', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} · dilewati otomatis, tidak di-retry sistem</small></p>
          <RetryButton id={item.draftId} title={titles[item.draftId] ?? item.title ?? 'video'} strong/></div>)}
      </div>}
      {waiting.length > 0 && <div className="pc-pop-list"><b>Video berikutnya</b>
        {/* A failed video always shows, with its "Coba lagi" button right under it, even when it is not among the next four. */}
        {[...waiting.slice(0, 4), ...waiting.slice(4).filter(item => item.retry)].map(item => { const label = queueLabel(item, state, nextRefill(status))!; const title = titles[item.draftId] ?? item.title ?? 'Video'; return <div key={item.draftId} className="pc-pop-item" data-failed={item.retry || undefined}><p><span>{item.profileName ? `Profil ${item.profileName}${item.account ? ` (${item.account})` : ''}: ` : ''}{title}</span><small data-tone={label.tone}>{new Date(item.scheduledAt).toLocaleString('id-ID', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} · {label.text}</small></p>
          {item.retry && <RetryButton id={item.draftId} title={title} strong/>}
          {(item.reason ?? '').startsWith('storyboard_') && <StoryboardActionButton draftId={item.draftId} reason={item.reason} title={title}/>}</div>; })}
      </div>}
      {/* Installing on another PC or a VPS is possible in every state, also while this connector is busy. */}
      {state !== 'off' && state !== 'warn' && <details className="pc-more"><summary>Pasang connector di PC lain atau VPS</summary>
        <WindowsInstall label="Unduh pemasang Windows"/>
        <VpsInstall/>
      </details>}
      <PushSetup/>
      <Link href="/dashboard/review" className="text-link" onClick={() => setOpen(false)}>Buka CCTV Office</Link>
    </div>}
  </div>;
}

// Push notifications on this device, and installing Asiko as an app. A held video, a stopped post and a PC that is
// off before a video is due are sent to every device switched on here.
let installPrompt: (Event & { prompt: () => Promise<void> }) | undefined;
if (typeof window !== 'undefined') window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event as typeof installPrompt; });
const pushText: Record<PushState, string> = {
  on: 'Notifikasi aktif di perangkat ini.', off: 'Notifikasi belum aktif di perangkat ini.',
  denied: 'Notifikasi diblokir browser. Izinkan lewat ikon gembok di samping alamat situs (atau Pengaturan → Notifikasi), lalu muat ulang.',
  install_first: 'Di iPhone/iPad: ketuk Bagikan → Tambahkan ke Layar Utama, buka Asiko dari ikon itu, lalu aktifkan notifikasi di sana.',
  unsupported: 'Browser ini tidak mendukung notifikasi push. Pakai Chrome (Android/PC) atau aplikasi Asiko di Layar Utama (iPhone).',
  no_server: 'Server belum siap mengirim notifikasi. Coba lagi sebentar lagi.',
};
// What the push service answered for a device, in plain words.
const pushResult = (status: string) => status === 'ok' ? 'terkirim'
  : status === 'gone' ? 'langganan kedaluwarsa, buka Asiko di perangkat itu lalu aktifkan lagi'
  : status === 'network' ? 'server tidak bisa menghubungi layanan notifikasi'
  : status === 'none' ? 'perangkat ini belum terdaftar, tekan Aktifkan notifikasi lagi'
  : status ? `ditolak layanan notifikasi (kode ${status})` : 'belum pernah dites';
export function PushSetup() {
  const [state, setState] = useState<PushState | 'wait'>('wait');
  const [devices, setDevices] = useState<PushDevice[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [installable, setInstallable] = useState(false);
  useEffect(() => {
    void pushState().then(setState).catch(() => setState('unsupported'));
    void pushDeviceList().then(setDevices);
    setInstallable(!!installPrompt && !standalone());
    const ready = () => setInstallable(!standalone());
    window.addEventListener('beforeinstallprompt', ready);
    return () => window.removeEventListener('beforeinstallprompt', ready);
  }, []);
  const act = (work: () => Promise<PushState | void>) => { setBusy(true); setNote(''); void work().then(next => { if (next) setState(next); })
    .catch(error => setNote(error instanceof Error && error.message === 'push_service_timeout' ? 'Browser tidak bisa menghubungi layanan notifikasinya. Cek koneksi internet, lalu coba lagi.' : 'Belum berhasil, coba lagi.')).finally(() => setBusy(false)); };
  if (state === 'wait') return null;
  return <div className="pc-push"><b>{state === 'on' ? <Bell size={15}/> : <BellOff size={15}/>} Notifikasi HP &amp; PC</b>
    <p className="compact-help">{pushText[state]}{state === 'on' ? ' Anda dikabari saat video ditahan cek visual (diingatkan tiap 6 jam), posting gagal, atau PC mati menjelang jadwal.' : ''}</p>
    <div className="pc-push-actions">
      {(state === 'off' || state === 'no_server') && <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => act(enablePush)}>{busy ? 'Mengaktifkan…' : 'Aktifkan notifikasi'}</button>}
      {state === 'on' && <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={() => act(async () => {
        const result = await sendTestPush();
        setNote(result.sent ? 'Tes terkirim ke perangkat ini. Kalau dalam 1 menit tidak muncul, cek pengaturan notifikasi HP: izinkan notifikasi untuk Chrome/aplikasi Asiko dan matikan mode hemat baterai atau Jangan Ganggu.'
          : `Tes belum sampai: ${pushResult(result.status)}.`);
        setDevices(await pushDeviceList());
        if (result.status === 'gone' || result.status === 'none') return 'off';
      })}>Kirim tes ke perangkat ini</button>}
      {state === 'on' && <button type="button" className="text-link" disabled={busy} onClick={() => act(async () => { await disablePush(); return 'off'; })}>Matikan di perangkat ini</button>}
      {installable && <button type="button" className="btn btn-outline btn-small" onClick={() => { void installPrompt?.prompt(); installPrompt = undefined; setInstallable(false); }}><Download size={15}/> Pasang aplikasi Asiko</button>}
    </div>
    {note && <p className="compact-help">{note}</p>}
    {devices.length > 0 && <ul className="pc-push-devices">{devices.map((device, index) => <li key={index}>
      <b>{device.name}{device.mine ? ' (perangkat ini)' : ''}</b> · {pushResult(device.status)}</li>)}</ul>}
  </div>;
}

/** Cek produksi otomatis untuk pemula: satu ringkasan jujur dari status. */
export function productionCheckSummary(status: FlowStatus | undefined) {
  const queue = status?.queue ?? [];
  const count = (states: string[]) => queue.filter(item => states.includes(item.state)).length;
  const working = (status?.machines ?? []).filter(item => item.busy).map(item => item.machine);
  // Fresh + ready + idle is not "no worker machine": name it, and name held
  // machines too, so Desktop-ready/VPS-held never reads as nothing moving.
  // A machine whose storyboard gate is closed (scan/maintenance owns the
  // Flow tab) is not "siap, menunggu pekerjaan" while scenes wait: name
  // the blocker instead (2026-12-21 Mukena sat behind a ready-looking VM).
  const readyIdle = (status?.machines ?? []).filter(item => item.fresh && !item.busy && item.flowReady && !item.resources?.held && !item.storyboardBlocked).map(item => item.machine);
  const storyboardBlockedMachines = (status?.machines ?? []).filter(item => item.fresh && !item.busy && item.storyboardBlocked)
    .map(item => `${item.machine} storyboard tertahan (${({ scanning: 'scan akun Flow', maintenance: 'perawatan connector', no_window: 'jendela Flow belum siap', no_pilot: 'pilot Flow belum siap', posting: 'sedang posting', controlling: 'layar dipakai pemilik', restart_pending: 'menunggu restart pembaruan' } as Record<string,string>)[item.storyboardBlocked!] ?? item.storyboardBlocked})`);
  const heldMachines = (status?.machines ?? []).filter(item => item.fresh && item.resources?.held).map(item => item.machine);
  const scheduleRetry = queue.filter(item => item.state === 'ready' && ['schedule_retry', 'schedule_unavailable'].includes(item.reason ?? '')).length;
  const next = queue.filter(item => ['queued', 'not_queued', 'ready'].includes(item.state))
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0];
  const waitingItem = queue.find(item => queueWaitReason(item));
  return {
    autopilotLastRun: status?.autopilot?.lastRun ?? null,
    autopilotCreated: status?.autopilot?.created ?? 0,
    schedulerLastRun: status?.scheduler?.lastRun ?? null,
    queued: count(['queued', 'not_queued']), running: count(['rendering', 'posting']), skipped: count(['skipped']),
    done: count(['ready', 'posted']), failed: count(['failed', 'post_failed']),
    scheduleRetry,
    workingMachines: working, readyIdleMachines: readyIdle, heldMachines, storyboardBlockedMachines,
    nextAt: next?.scheduledAt ?? null, nextTitle: next?.title ?? null,
    waiting: waitingItem ? (queueWaitReason(waitingItem) + (waitingItem.detail ? ': ' + waitingItem.detail : '')) : null,
    waitingDraftId: waitingItem?.draftId ?? null, waitingReason: waitingItem?.reason ?? null, waitingTitle: waitingItem?.title ?? null,
  };
}
export function ProductionCheck({ status }: { status: FlowStatus | undefined }) {
  const check = productionCheckSummary(status);
  const when = (value: number | null) => value ? new Date(value).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' : 'belum tercatat sejak server menyala';
  return <div className="pc-pop-list"><b>Cek produksi otomatis</b>
    <p><span>Autopilot terakhir jalan</span><small>{when(check.autopilotLastRun)} · {check.autopilotCreated} konten dibuat sejak server menyala</small></p>
    <p><span>Penjadwal antrean</span><small>terakhir {when(check.schedulerLastRun)}</small></p>
    <p><span>Job</span><small>{check.queued} antre · {check.running} berjalan · {check.done} selesai/siap{check.skipped ? ` · ${check.skipped} dilewati` : ''}{check.scheduleRetry ? ` (${check.scheduleRetry} menunggu penjadwalan TikTok)` : ''} · {check.failed} gagal/ditahan</small></p>
    <p><span>Mesin pekerja</span><small>{[
      check.workingMachines.length ? check.workingMachines.join(', ') + ' sedang bekerja' : '',
      check.readyIdleMachines.length ? check.readyIdleMachines.join(', ') + ' siap, menunggu pekerjaan berikutnya' : '',
      check.heldMachines.length ? check.heldMachines.join(', ') + ' ditahan sumber daya' : '',
      check.storyboardBlockedMachines.length ? check.storyboardBlockedMachines.join(' · ') : '',
    ].filter(Boolean).join(' · ') || 'tidak ada mesin yang sedang bekerja'}</small></p>
    <p><span>Jadwal berikutnya</span><small>{check.nextAt ? new Date(check.nextAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' + (check.nextTitle ? ' · ' + check.nextTitle : '') : 'belum ada'}</small></p>
    {check.waiting && <p><span>Alasan menunggu</span><small data-tone="bad">{check.waiting}</small></p>}
    {check.waitingDraftId && (check.waitingReason ?? '').startsWith('storyboard_') && <StoryboardActionButton draftId={check.waitingDraftId} reason={check.waitingReason} title={check.waitingTitle ?? 'video'}/>}
  </div>;
}

// Direct action on a storyboard waiting reason: approve the whole storyboard
// and render now, or regenerate only the blocking scenes. No dead-end text.
export function StoryboardActionButton({ draftId, reason, title }: { draftId: string; reason?: string | null; title: string }) {
  const [open, setOpen] = useState(false);
  const [video, setVideo] = useState<string>();
  useEffect(() => {
    if (!open) return;
    let live = true; let url: string | undefined;
    fetch('/api/integrations/tiktok/schedule?preview=' + encodeURIComponent(draftId), { cache: 'no-store' })
      .then(async r => { if (!r.ok) return; const blob = await r.blob(); if (live && blob.size) { url = URL.createObjectURL(blob); setVideo(url); } })
      .catch(() => undefined);
    return () => { live = false; if (url) URL.revokeObjectURL(url); setVideo(undefined); };
  }, [open, draftId]);
  // Tinjau first: approval only happens inside the preview popup, never from
  // the status panel / next-video list directly.
  return <>
    <button type="button" className="btn btn-primary btn-small" onClick={() => setOpen(true)}>Tinjau</button>
    {open && <Modal title={title} wide onClose={() => setOpen(false)}>
      {video && <FullscreenVideo src={video} style={{ width: '100%', maxHeight: '50vh', borderRadius: 12 }} />}
      <Storyboard draftId={draftId} onDone={() => setOpen(false)} fallback={<p className="compact-help">Storyboard belum tersedia untuk draft ini.</p>} />
    </Modal>}
  </>;
}

// Pindai ulang akun Flow per mesin: same scan command as Layar connector,
// without opening the screen. Disabled while that machine renders/posts.
export function RescanButton({ machine, busy, progress }: { machine: string; busy?: boolean; progress?: ScanProgress | null }) {
  const [state, setState] = useState<'idle' | 'sending' | 'error'>('idle');
  const [now, setNow] = useState(Date.now());
  const scanning = progress?.state === 'scanning' && !scanIsStale(progress, now);
  const stale = scanIsStale(progress, now);
  useEffect(() => {
    if (progress?.state !== 'scanning') return;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [progress?.state, progress?.updatedAt]);
  async function send(type: 'scan' | 'scan_cancel') {
    setState('sending');
    const response = await fetch('/api/screen', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ machine, input: { type } }) }).catch(() => undefined);
    setState(response?.ok ? 'idle' : 'error');
  }
  return <span className="pc-scan-actions">
    {scanning
      ? <button type="button" className="btn btn-outline btn-small" onClick={() => void send('scan_cancel')}>Batalkan pindai</button>
      : <SubmitButton className="btn btn-outline btn-small" busy={state === 'sending'} busyLabel="Mengirim…" disabled={busy} onClick={() => void send('scan')}
          title={busy ? 'Tunggu render/posting selesai' : 'Pindai ulang akun Flow di mesin ini'}>
          {state === 'error' ? 'Gagal, coba lagi' : 'Pindai ulang'}</SubmitButton>}
    {(progress || stale) && <small className="pc-scan-progress" data-tone={stale || progress?.state === 'timeout' ? 'bad' : undefined}>{scanProgressText(progress, now)}</small>}
  </span>;
}

export function FixButton({ ids }: { ids: string[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <>
    <SubmitButton className="btn btn-primary btn-small" busy={busy} busyLabel="Memperbaiki…" onClick={() => { setBusy(true); setError(''); fixQueued(ids).catch(problem => { setBusy(false); setError(problem instanceof Error ? problem.message : 'gagal'); }); }}>
      {`Perbaiki ${ids.length} video: pakai akun TikTok profil ini`}</SubmitButton>
    {error && <p className="compact-help pc-pop-error">Belum berhasil ({error}). Coba lagi.</p>}
  </>;
}

// A render that failed after Flow charged credits is only tried again on request, since a retry costs credits again.
// `post`: the video is made, only its post stopped; posting it again costs no credits, but it may already be on
// TikTok when the post stopped after "Post" was pressed, so the owner checks the account first.
// `approve`: a culinary review held by its visual check (karakter berubah) is posted once the owner watched it.
// `quiet`: the short label of `strong`, in the outline style (a second button next to the main one).
export function RetryButton({ id, title, post = false, approve = false, regenerate = false, strong = false, quiet = false }: { id: string; title: string; post?: boolean; approve?: boolean; regenerate?: boolean; strong?: boolean; quiet?: boolean }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  async function retry() {
    if (!confirm(regenerate ? `Regenerate "${title}"? Ini memakai kredit Flow lagi. Alasan QC dibawa ke prompt perbaikan, video lama tidak akan diposting, dan hasil baru dicek QC lagi.` : approve ? `Posting "${title}"? Pastikan videonya sudah Anda tonton dan layak tayang.` : post ? `Posting ulang "${title}" sekarang? Pastikan video ini belum muncul di akun TikTok, supaya tidak tayang dua kali.` : `Render ulang "${title}"? Ini memakai kredit Flow lagi.`)) return;
    setState('busy');
    const response = await fetch('/api/production/schedule', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(regenerate ? { draftId: id, regenerateHeld: true } : approve ? { draftId: id, approvePost: true } : post ? { draftId: id, retryPost: true } : { draftId: id, retry: true }) }).catch(() => undefined);
    setState(response?.ok ? 'done' : 'error');
  }
  // `strong`: shown right under the failed video, so the button says only what it does, in the primary colour.
  return <SubmitButton className={`btn ${strong && !quiet ? 'btn-primary' : 'btn-outline'} btn-small retry-btn`} busy={state === 'busy'} busyLabel="Memproses…" disabled={state === 'done'} onClick={retry}>
    {state !== 'done' && <RotateCcw size={15}/>}
    {state === 'done' ? (regenerate ? 'Regenerate masuk antrean' : post || approve ? 'Diposting sebentar lagi' : 'Masuk antrean lagi') : state === 'error' ? 'Gagal, coba lagi' : regenerate ? 'Regenerate' : approve ? 'Setujui & posting' : strong ? (post ? 'Coba posting lagi' : 'Coba lagi') : `${post ? 'Coba posting lagi' : 'Coba lagi'}: ${title}`}</SubmitButton>;
}

// "Jadwalkan ulang" for a finished video that missed its time: Asiko's next free posting time is offered first, the
// following ones in the list. The video is posted then, with its caption and product, without rendering it again.
const slotText = (iso: string) => new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB';
export function RescheduleButton({ id, title, suggest, onDone }: { id: string; title: string; suggest: string[]; onDone?: () => void }) {
  const [at, setAt] = useState(suggest[0] ?? '');
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  if (!suggest.length) return null;
  async function move() {
    if (!confirm(`Jadwalkan ulang "${title}" ke ${slotText(at)}? Pastikan video ini belum muncul di akun TikTok, supaya tidak tayang dua kali.`)) return;
    setState('busy');
    const response = await fetch('/api/production/schedule', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ draftId: id, reschedulePost: true, at }) }).catch(() => undefined);
    setState(response?.ok ? 'done' : 'error');
    if (response?.ok) onDone?.();
  }
  if (state === 'done') return <p className="compact-help">Dijadwalkan ulang ke <b>{slotText(at)}</b>.</p>;
  return <div className="reschedule">
    <label className="compact-help">Jadwal baru (saran Asiko)
      <select value={at} onChange={event => setAt(event.target.value)} disabled={state === 'busy'}>
        {suggest.map((slot, index) => <option key={slot} value={slot}>{slotText(slot)}{index === 0 ? ' · paling cepat' : ''}</option>)}
      </select>
    </label>
    <SubmitButton className="btn btn-primary btn-small retry-btn" busy={state === 'busy'} busyLabel="Memproses…" onClick={move}>
      <CalendarClock size={15}/> {state === 'error' ? 'Gagal, coba lagi' : 'Jadwalkan ulang'}</SubmitButton>
  </div>;
}

// "Pasang di VPS (Linux)": one command for the VPS terminal, so production runs while the PC is off.
// The Windows installer carries a new connector token, so it is made only by pressing this button (a POST from the
// dashboard), never by opening a link. The browser saves the .cmd file and stays on the page.
function WindowsInstall({ label }: { label: string }) {
  return <form method="post" action="/api/connector/installer?file=windows" className="pc-install-form">
    <button type="submit" className="btn btn-outline"><Download size={16}/> {label}</button>
  </form>;
}

export function VpsInstall() {
  const [command, setCommand] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'copied' | 'error'>('idle');
  async function make() {
    setState('busy');
    const response = await fetch('/api/connector/installer', { method: 'POST' }).catch(() => undefined);
    const value = await response?.json().catch(() => undefined);
    if (!response?.ok || !value?.command) return setState('error');
    setCommand(value.command); setState('idle');
  }
  return <div className="vps-install"><b>Atau pasang di VPS (Linux)</b>
    <p className="compact-help">Produksi tetap jalan walau PC mati. VPS perlu desktop (VNC) dengan Chrome yang sudah login Flow/TikTok.</p>
    {!command ? <button type="button" className="btn btn-outline" disabled={state === 'busy'} onClick={() => void make()}>{state === 'busy' ? 'Membuat…' : state === 'error' ? 'Gagal, coba lagi' : 'Buat perintah pasang VPS'}</button>
      : <><code className="vps-command">{command}</code>
        <button type="button" className="btn btn-outline btn-small" onClick={() => { void navigator.clipboard?.writeText(command); setState('copied'); }}>{state === 'copied' ? 'Tersalin' : 'Salin perintah'}</button>
        <ol><li>Tempel di terminal VPS (SSH) lalu Enter.</li>
          <li>Pakai profil Chrome yang sudah login: tambahkan <code>--chrome-profile /home/ubuntu/.config/google-chrome</code> di akhir perintah.</li>
          <li>Perintah ini berisi kunci connector: jangan dibagikan. Membuat perintah baru membuat kunci lama tidak berlaku setelah 5 kunci baru.</li></ol></>}
  </div>;
}
