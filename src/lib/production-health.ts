// WHAT STOPS PRODUCTION, checked from the same facts on the server (push to the owner's phone) and in the dashboard
// (the red "Perlu tindakan segera" banner). Pure: no database, no clock of its own, so it can run anywhere and be
// tested. Each blocker says what is wrong, what it holds up, and where to fix it.
//
// "urgent": a video will not be made or posted unless someone acts (PC off before a due video, no Flow credit, a
// post that stopped, Autopilot that cannot write, a TikTok Shop sign-in about to run out...).
// "warn": production still runs, but something should be looked at (a held video, a slow render, a product that has
// no TikTok Shop ID for its yellow cart).

import { failCode, failName } from './fail-code';

export type HealthQueueItem = { draftId: string; scheduledAt: string; state: string; reason: string | null; retry?: boolean; detail?: string; title?: string; profileId?: string; profileName?: string; account?: string; accountRef?: string; autoRetry?: { kind: string; attempt: number; budget: number; nextAt?: number | null; owner?: boolean; waiting?: string; sinceAt?: number | null } };
export type HealthInput = {
  now: number;
  queue: HealthQueueItem[];
  // When a connector last reported (null: never). It is "off" 10 minutes after its last report.
  lastReportAt: number | null;
  // Balance of every Google Flow account the connector sees (null: not read). Undefined: the connector did not say.
  credits?: (number | null)[];
  workerError?: string | null;
  scheduler?: { lastRun: number | null; error: string | null };
  autopilotProblems?: Record<string, string>;
  autopilotDiagnostics?: Record<string, { code: string; account: string; profiles: string[]; detail: string; profileId?: string; profileName?: string }>;
  drafts?: { count: number; cap: number };
  // TikTok Shop creators: when their sign-in (refresh token) runs out.
  shop?: { username: string; refreshUntil: number; profileId?: string; profileName?: string; account?: string }[];
  // Videos of the next two days posted with the yellow cart whose product has no TikTok Shop ID.
  cartGaps?: (string | { title: string; profileId?: string; profileName?: string; account?: string })[];
  // Yellow-cart videos of the next two days whose brief has no product at all (posted without a cart).
  cartless?: (string | { title: string; profileId?: string; profileName?: string; account?: string })[];
  // Accounts signed out of a connector window (connector statusPayload `signedOut`): TikTok stops posting for that
  // account, a Flow account stops rendering. Already filtered by the server (signed in elsewhere, too old).
  signedOut?: { kind: 'tiktok' | 'flow'; account: string; machine?: string; since?: string; profileId?: string; profileName?: string }[];
  // When the newest daily database copy was made (lib/db-backup); null when there is none. Undefined: not known.
  backupAt?: number | null;
  // How long the server has been running, so a fresh install is not told off for having no copy yet.
  upSince?: number;
  // The maintenance agents' reports (connector/maintenance.mjs on each machine, lib/server-maintenance on the server).
  maintenance?: MaintenanceReport[];
  // Lane render azka (flag ASIKO_AZKA_LANE): keadaan terakhir worker server.
  azka?: { enabled: boolean; healthy: boolean; detail: string; updatedAt: number; todayScenes: number };
};
export type MaintenanceItem = { id: string; label: string; state: 'ok' | 'repaired' | 'adapted' | 'failed'; note: string };
export type MaintenanceReport = { machine?: string; at?: string | null; items?: MaintenanceItem[]; events?: (MaintenanceItem & { at: string })[] };
export type Blocker = { key: string; level: 'urgent' | 'warn'; title: string; body: string; href: string; action: string;
  // Every production warning is scoped: one business profile (and its account), or a genuinely shared machine/server.
  scope: 'profile' | 'shared'; profileId?: string; profileName?: string; account?: string; accountRef?: string;
  // False when lib/notifier already pushes this one with its own wording.
  push: boolean;
  // A warning that still goes to the owner's phone (urgent ones always do).
  notify?: boolean;
  // A report of the maintenance agent: something it repaired or adapted by itself. Shown on the Beranda in its own
  // panel and told to the phone once; nothing to do.
  report?: boolean };

// Readiness waits and failures the system retries by itself (bounded
// auto-recovery, lib/production-scheduler AUTO_RETRY_CODES) are not a
// separate worker-error banner: the failed video already says it is being
// retried automatically (2026-12-18).
const QUIET = new Set(['no_profile', 'insufficient_credits', 'flow_not_ready', 'flow_unreachable', 'flow_ui_changed', 'flow_usage_limit', 'not_ready_to_render', 'delivery_pending', 'render_interrupted',
  'render_failed', 'flow_render_failed', 'flow_queue_failed', 'flow_result_mismatch', 'flow_file_missing', 'flow_file_empty',
  'chrome_not_started', 'chrome_not_found', 'resource_held', 'disk_free_low']);
export const OFFLINE_AFTER_MS = 10 * 60_000;
const HOUR = 3600_000;
const short = (text: string | undefined) => (text ?? 'Video').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Video';
const list = (titles: (string | undefined)[]) => {
  const names = [...new Set(titles.map(short))];
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ` dan ${names.length - 3} lainnya` : '');
};
const PENDING = new Set(['queued', 'rendering']);
type Scoped = { profileId?: string; profileName?: string; account?: string; accountRef?: string; autoRetry?: { kind: string; attempt: number; budget: number; nextAt?: number | null; owner?: boolean; waiting?: string; sinceAt?: number | null } };
const scopeOf = (item: Scoped) => ({ scope: 'profile' as const, profileId: item.profileId, profileName: item.profileName, account: item.account, accountRef: item.accountRef });
const profileLabel = (item: Scoped) => item.profileName ? `Profil ${item.profileName}${item.account ? ` (${item.account})` : ''}` : item.account ? `Akun ${item.account}` : 'Profil ini';
const groupByProfile = <T extends Scoped>(items: T[]) => {
  const groups = new Map<string, T[]>();
  for (const item of items) { const key = `${item.profileId ?? item.profileName ?? 'profile'}\0${item.accountRef ?? item.account ?? ''}`; groups.set(key, [...(groups.get(key) ?? []), item]); }
  return [...groups.values()];
};
const scopedTitle = (items: Scoped[], title: string) => `${profileLabel(items[0])}: ${title}`;
const waitNames: Record<string, string> = {
  no_tiktok: 'belum ada akun TikTok untuk video ini', tiktok_disconnected: 'akun TikTok video ini sudah tidak tersambung',
  no_production: 'produksi akun TikTok ini belum diatur', production_off: 'produksi otomatis akun ini dimatikan',
};
const waitFix: Record<string, [string, string]> = {
  no_tiktok: ['/dashboard/settings#tiktok', 'Sambungkan TikTok'], tiktok_disconnected: ['/dashboard/settings#tiktok', 'Sambungkan ulang'],
  no_production: ['/dashboard/settings#produksi', 'Atur produksi'], production_off: ['/dashboard/settings#produksi', 'Nyalakan produksi'],
};
const autopilotText: Record<string, [string, string, string]> = {
  quota_full: ['urgent', 'Autopilot berhenti: kuota konten penuh', 'Hapus konten lama yang sudah tayang agar Autopilot bisa menulis video baru.'],
  no_products: ['warn', 'Autopilot menunggu produk', 'Belum ada produk aktif di profil bisnis akun ini, jadi Autopilot tidak menulis video.'],
  no_business_profile: ['warn', 'Autopilot menunggu profil bisnis', 'Akun TikTok ini belum terhubung ke profil bisnis, jadi Autopilot tidak menulis video.'],
};

export function productionBlockers(input: HealthInput): Blocker[] {
  const { now, queue } = input;
  // Lane azka aktif (mulai dari nol, 2026-12-25): render bukan lagi urusan
  // connector Flow. Blocker Flow lama (PC mati untuk render, kredit Flow,
  // worker Flow, akun Flow keluar) tidak ditampilkan; yang tetap tampil
  // hanya lane azka + posting TikTok + hal yang benar-benar menahan tayang.
  const azka = input.azka?.enabled === true;
  const out: Blocker[] = [];
  const add = (blocker: Omit<Blocker, 'push' | 'scope'> & { push?: boolean; scope?: Blocker['scope'] }) =>
    out.push({ push: true, scope: blocker.profileId || blocker.profileName || blocker.account ? 'profile' : 'shared', ...blocker });
  const future = (item: HealthQueueItem) => Date.parse(item.scheduledAt) > now;
  const dueWithin = (item: HealthQueueItem, ms: number) => Date.parse(item.scheduledAt) - now < ms;
  const needsPc = queue.filter(item => PENDING.has(item.state) || item.state === 'not_queued' && item.reason === 'waiting_scheduler');
  const affected = (items: Scoped[]) => [...new Set(items.map(profileLabel))].join(', ');

  if (input.scheduler) {
    const { lastRun, error } = input.scheduler;
    if (error === 'workspace_unreadable') add({ key: 'scheduler-unreadable', level: 'urgent', scope: 'shared', title: 'Server bersama: penjadwal tidak bisa membaca data',
      body: 'Server tidak bisa membaca ruang kerja, jadi tidak ada video profil mana pun yang masuk antrean. Periksa kunci penyimpanan dan database di VPS.', href: '/dashboard/review', action: 'Lihat CCTV' });
    else if (lastRun === null || now - lastRun > 2 * 60_000) add({ key: 'scheduler-stopped', level: 'urgent', scope: 'shared', title: 'Server bersama: penjadwal produksi berhenti',
      body: 'Server tidak memasukkan video profil mana pun ke antrean sejak ' + (lastRun === null ? 'menyala' : Math.round((now - lastRun) / 60_000) + ' menit lalu') + '. Mulai ulang layanan Asiko di VPS.', href: '/dashboard/review', action: 'Lihat CCTV' });
  }

  if (input.azka?.enabled && (!input.azka.healthy || now - input.azka.updatedAt > 10 * 60_000)) {
    add({ key: 'azka-lane', level: 'urgent', scope: 'shared',
      title: 'Mesin render azka belum jalan',
      body: (input.azka.detail || 'Worker lane azka belum melapor.') +
        ` Scene hari ini: ${input.azka.todayScenes}. Periksa ASIKO_AZKA_LANE dan kunci API azka di server.`,
      href: '/dashboard/review', action: 'Lihat CCTV' });
  }

  const offline = !azka && (input.lastReportAt === null || now - input.lastReportAt > OFFLINE_AFTER_MS);
  const dueSoon = needsPc.filter(item => future(item) && dueWithin(item, 6 * HOUR));
  for (const items of offline ? groupByProfile(dueSoon) : []) add({ key: 'pc-offline:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'urgent', push: false, ...scopeOf(items[0]),
    title: scopedTitle(items, 'PC atau connector mati'),
    body: `${items.length} video ${profileLabel(items[0])} tayang dalam 6 jam (${list(items.map(item => item.title))}) belum bisa dirender. Nyalakan PC dan Asiko Connector.`,
    href: 'asiko-connector://start', action: 'Nyalakan connector' });

  const nextDay = needsPc.filter(item => dueWithin(item, 24 * HOUR));
  if (!azka && !offline && nextDay.length && input.credits) {
    const known = input.credits.filter((value): value is number => typeof value === 'number');
    const problem = !input.credits.length ? ['flow-no-account', 'belum ada akun Google Flow di connector', 'Connector menyala tapi tidak ada akun Flow yang login']
      : known.length === input.credits.length && known.every(value => value <= 0) ? ['flow-no-credit', 'kredit Google Flow habis', 'Semua akun Flow tidak punya kredit'] : undefined;
    if (problem) for (const items of groupByProfile(nextDay)) add({ key: problem[0] + ':' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'urgent', ...scopeOf(items[0]),
      title: scopedTitle(items, problem[1]), body: `${problem[2]}, jadi ${items.length} video ${profileLabel(items[0])} tidak bisa dirender. Login/tambah akun Flow atau tunggu kredit diisi ulang.`,
      href: '/dashboard/settings#flow', action: 'Buka Google Flow' });
  }

  // Reconciliation: credit exists on paper but render says no usable
  // account (stale read, wrong machine, scan pending). Say so plainly
  // instead of "10 punya kredit" next to "render gagal kredit".
  const creditBlocked = queue.filter(item => ['no_profile', 'insufficient_credits', 'flow_balance_wait'].includes(failCode(item.reason)));
  if (!azka && !offline && creditBlocked.length && input.credits?.some(value => typeof value === 'number' && value > 0))
    for (const items of groupByProfile(creditBlocked)) add({ key: 'flow-credit-unusable:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'urgent', ...scopeOf(items[0]),
      title: scopedTitle(items, 'kredit Flow ada tapi belum bisa dipakai render'),
      body: `${list(items.map(item => item.title))} menunggu akun Flow yang siap. Saldo yang tampil mungkin basi, belum terbaca segar, atau akunnya di mesin yang belum siap; pindai akun berjalan otomatis dan render dilanjutkan begitu ada akun siap dengan kredit cukup.`,
      href: '/dashboard/settings#flow', action: 'Lihat akun Flow' });
  const failedRenders = queue.filter(item => item.state === 'failed' && item.retry);
  const code = failCode(input.workerError);
  if (!azka && !offline && code && needsPc.length && !failedRenders.length && !QUIET.has(code) && !code.startsWith('posting: '))
    for (const items of groupByProfile(needsPc)) add({ key: 'worker-error:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'warn', ...scopeOf(items[0]),
      title: scopedTitle(items, 'connector melaporkan masalah'), body: `${failName(code).slice(0, 160)} Masalah mesin bersama ini menahan video ${profileLabel(items[0])}.`, href: '/dashboard/review', action: 'Lihat CCTV' });
  for (const items of groupByProfile(failedRenders)) add({ key: 'render-failed:' + (items[0].profileId ?? items[0].profileName ?? 'profile') + (items[0].accountRef || items[0].account ? ':' + (items[0].accountRef ?? items[0].account) : ''), level: 'urgent', push: false, ...scopeOf(items[0]),
    title: scopedTitle(items, `${items.length} render gagal`),
    body: `${list(items.map(item => item.title))} gagal dibuat untuk ${profileLabel(items[0])}. Tekan Coba lagi di bawah video itu untuk merender ulang${azka ? ' lewat lane azka' : ' (memakai kredit Flow lagi)'}.`, href: '/dashboard?pc=1', action: 'Lihat video' });
  const CART = new Set(['cart_unavailable', 'shop_creator_disconnected']);
  const noCart = queue.filter(item => item.state === 'post_failed' && CART.has(item.reason ?? ''));
  for (const items of groupByProfile(noCart)) {
    const disconnected = items.some(item => item.reason === 'shop_creator_disconnected');
    add({ key: 'cart-held:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'urgent', push: false, ...scopeOf(items[0]),
      title: scopedTitle(items, `${items.length} video ditahan: keranjang kuning tidak bisa dipasang`),
      body: disconnected ? `${list(items.map(item => item.title))} belum diposting karena akun TikTok Shop ${profileLabel(items[0])} tidak tersambung. Sambungkan ulang; sesudah tersambung Asiko mempostingnya lagi otomatis.`
        : `${list(items.map(item => item.title))} belum diposting karena ID produk TikTok Shop ${profileLabel(items[0])} tidak ditemukan. Isi ID produk (angka 17…) di menu Produk; sesudah terisi Asiko mempostingnya lagi otomatis.`,
      href: disconnected ? '/dashboard/settings#tiktok-shop' : '/dashboard/catalog', action: disconnected ? 'Sambungkan TikTok Shop' : 'Buka Produk' });
  }
  const stopped = queue.filter(item => item.state === 'post_failed' && item.reason !== 'qc_failed' && !CART.has(item.reason ?? ''));
  for (const items of groupByProfile(stopped)) {
    const owner = items.some(item => item.autoRetry?.owner);
    add({ key: 'post-stopped:' + (items[0].profileId ?? items[0].profileName ?? 'profile') + (items[0].accountRef || items[0].account ? ':' + (items[0].accountRef ?? items[0].account) : ''), level: owner ? 'urgent' : 'warn', push: false, ...scopeOf(items[0]),
    title: scopedTitle(items, owner ? `${items.length} posting TikTok perlu keputusanmu` : `${items.length} posting TikTok dicoba lagi otomatis`),
    body: owner
      ? `${list(items.map(item => item.title))} sudah jadi tapi belum tayang di ${items[0].account ?? profileLabel(items[0])}, dan hasil postingnya tetap tidak pasti sesudah dicek ke TikTok. Periksa akunnya, lalu pakai tombol di Beranda profil ini.`
      : `${list(items.map(item => item.title))} sudah jadi tapi belum tayang di ${items[0].account ?? profileLabel(items[0])}. Asiko mengeceknya ke TikTok agar tidak dobel lalu mencoba lagi otomatis; kamu tidak perlu menekan apa pun.`,
    href: '/dashboard', action: 'Buka Beranda' });
  }
  const held = queue.filter(item => item.state === 'post_failed' && item.reason === 'qc_failed');
  for (const items of groupByProfile(held)) add({ key: 'held:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'warn', push: false, ...scopeOf(items[0]),
    title: scopedTitle(items, `${items.length} video ditahan cek visual`), body: `${list(items.map(item => item.title))}: tonton dulu, lalu tekan Setujui & posting.`, href: '/dashboard?pc=1', action: 'Tonton video' });
  const stuckPosting = queue.filter(item => item.state === 'posting' && now - Date.parse(item.scheduledAt) > 90 * 60_000);
  for (const items of groupByProfile(stuckPosting)) add({ key: 'posting-stuck:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'urgent', ...scopeOf(items[0]),
    title: scopedTitle(items, 'posting macet'), body: `${list(items.map(item => item.title))} sudah lebih dari 90 menit dalam proses posting ke ${items[0].account ?? profileLabel(items[0])}. Periksa jendela Chrome connector atau TikTok Studio.`, href: '/dashboard?pc=1', action: 'Lihat video' });
  const readyLate = queue.filter(item => item.state === 'ready' && item.reason !== 'tiktok_scheduled' && now - Date.parse(item.scheduledAt) > 45 * 60_000);
  for (const items of groupByProfile(readyLate)) {
    const retry = items[0].autoRetry;
    const waiting = retry?.waiting === 'backoff' && retry.nextAt
      ? ` Dicoba lagi otomatis berikutnya ${new Date(retry.nextAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false })} WIB (percobaan ${retry.attempt} dari ${retry.budget}).`
      : retry?.waiting === 'connector'
        ? ` Menunggu connector mengambil postingnya (percobaan ${retry.attempt} dari ${retry.budget}); retry berjalan otomatis tanpa klik pemilik.`
        : retry ? ` Dicoba lagi otomatis (percobaan ${retry.attempt} dari ${retry.budget}).` : '';
    add({ key: 'ready-late:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'urgent', ...scopeOf(items[0]),
    title: scopedTitle(items, 'video siap tapi belum diposting'), body: `${list(items.map(item => item.title))} sudah jadi, tapi lewat jadwal tanpa diposting ke ${items[0].account ?? profileLabel(items[0])}.${waiting}`, href: '/dashboard?pc=1', action: 'Lihat video' });
  }
  const slow = queue.filter(item => item.state === 'rendering' && now - Date.parse(item.scheduledAt) > HOUR);
  for (const items of groupByProfile(slow)) add({ key: 'render-late:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'warn', ...scopeOf(items[0]),
    title: scopedTitle(items, 'render melewati jadwal'), body: `${list(items.map(item => item.title))} masih dirender lebih dari 1 jam setelah jadwalnya. Video akan dipindah ke jam posting berikutnya.`, href: '/dashboard/review', action: 'Lihat CCTV' });

  const waiting = new Map<string, HealthQueueItem[]>();
  for (const item of queue) if (item.state === 'not_queued' && item.reason && waitNames[item.reason] && future(item)) {
    const key = item.reason + ':' + (item.profileId ?? item.profileName ?? item.account ?? 'profile');
    waiting.set(key, [...(waiting.get(key) ?? []), item]);
  }
  for (const [key, items] of waiting) { const reason = items[0].reason!; add({ key: 'not-queued:' + key, level: 'urgent', ...scopeOf(items[0]),
    title: scopedTitle(items, `${items.length} video tidak akan diproduksi`), body: `${list(items.map(item => item.title))}: ${waitNames[reason]}.`, href: waitFix[reason][0], action: waitFix[reason][1] }); }

  for (const [accountId, problemCode] of Object.entries(input.autopilotProblems ?? {})) {
    const text = autopilotText[problemCode];
    const diagnostic = input.autopilotDiagnostics?.[accountId];
    if (!text) continue;
    const account = diagnostic?.account;
    const profileName = diagnostic?.profileName;
    add({ key: 'autopilot:' + problemCode + ':' + (account ?? accountId), level: text[0] as Blocker['level'], scope: 'profile', profileId: diagnostic?.profileId, profileName, account,
      title: `${profileName ? `Profil ${profileName}` : 'Profil bisnis'}${account ? ` (${account})` : ''}: ${text[1].replace(/^Autopilot\s*/, 'Autopilot ')}`,
      body: diagnostic?.detail ?? text[2], href: problemCode === 'quota_full' ? '/dashboard/content' : problemCode === 'no_business_profile' ? '/dashboard/settings#profil' : '/dashboard/catalog',
      action: problemCode === 'quota_full' ? 'Buka Draft' : problemCode === 'no_business_profile' ? 'Buka Profil bisnis' : 'Buka Produk' });
  }
  if (input.drafts && input.drafts.count >= input.drafts.cap - 10 && !Object.values(input.autopilotProblems ?? {}).includes('quota_full'))
    add({ key: 'drafts-full', level: input.drafts.count >= input.drafts.cap ? 'urgent' : 'warn', scope: 'shared', title: 'Ruang kerja bersama: kuota konten hampir penuh',
      body: `${input.drafts.count} dari ${input.drafts.cap} konten semua profil terpakai. Konten lama yang sudah tayang dibersihkan otomatis; bila tetap penuh, hapus draft yang tidak dipakai.`, href: '/dashboard/content', action: 'Buka Draft' });

  for (const creator of input.shop ?? []) {
    const left = creator.refreshUntil - now;
    if (left > 7 * 24 * HOUR) continue;
    const name = creator.username ? '@' + creator.username : 'TikTok Shop';
    add({ key: 'shop-expiry:' + (creator.profileId ?? creator.username ?? 'shop'), level: left < 3 * 24 * HOUR ? 'urgent' : 'warn', ...scopeOf({ ...creator, account: creator.account ?? name }),
      title: `${profileLabel({ ...creator, account: creator.account ?? name })}: sambungan TikTok Shop ${name} ${left <= 0 ? 'kedaluwarsa' : 'segera habis'}`,
      body: left <= 0 ? `Video keranjang kuning ${profileLabel(creator)} tidak bisa diposting lewat TikTok Shop. Sambungkan ulang sekarang.`
        : `Berakhir dalam ${Math.max(1, Math.round(left / (24 * HOUR)))} hari. Sambungkan ulang agar keranjang kuning ${profileLabel(creator)} tetap terpasang.`,
      href: '/dashboard/settings#tiktok-shop', action: 'Sambungkan ulang' });
  }
  const since = (value?: string) => { const at = Date.parse(value ?? ''); return Number.isFinite(at) ? ' sejak ' + new Date(at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' : ''; };
  const where = (machine?: string) => machine ? ` (${machine})` : '';
  for (const item of input.signedOut ?? []) {
    if (item.kind === 'tiktok') add({ key: 'signed-out:tiktok:' + item.account.toLowerCase(), level: 'urgent', ...scopeOf({ ...item, account: '@' + item.account }),
      title: `${profileLabel({ ...item, account: '@' + item.account })}: TikTok @${item.account} keluar dari jendela connector`,
      body: `TikTok @${item.account} tidak lagi login di jendela Chrome connector${where(item.machine)}${since(item.since)}, jadi video ${profileLabel(item)} tidak bisa diposting. Buka Lihat layar → TikTok lalu login lagi.`,
      href: '/dashboard/layar?for=tiktok' + (item.machine ? '&machine=' + encodeURIComponent(item.machine) : ''), action: 'Login TikTok' });
    else if (!azka) add({ key: 'signed-out:flow:' + item.account.toLowerCase(), level: 'warn', notify: true, scope: 'shared',
      title: `Mesin bersama${where(item.machine)}: akun Flow ${item.account} keluar dari jendela connector`,
      body: `${item.account} tidak lagi login di jendela Chrome connector${where(item.machine)}${since(item.since)}, jadi kreditnya tidak dipakai untuk render${needsPc.length ? ` profil terdampak: ${affected(needsPc)}` : ''}. Buka Lihat layar → Tambah akun Google (Flow) lalu login lagi.`,
      href: '/dashboard/layar?for=flow' + (item.machine ? '&machine=' + encodeURIComponent(item.machine) : ''), action: 'Login Flow' });
  }
  const cartItems = (values: HealthInput['cartGaps']) => (values ?? []).map(value => typeof value === 'string' ? { title: value } : value);
  for (const items of groupByProfile(cartItems(input.cartGaps))) add({ key: 'cart-gap:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'warn', ...scopeOf(items[0]),
    title: scopedTitle(items, 'keranjang kuning bisa tidak terpasang'),
    body: `${list(items.map(item => item.title))}: produk ${profileLabel(items[0])} belum punya ID TikTok Shop. Isi ID produk (angka 17…) di menu Produk profil ini supaya pasti.`, href: '/dashboard/catalog', action: 'Buka Produk' });
  for (const items of groupByProfile(cartItems(input.cartless))) add({ key: 'cart-none:' + (items[0].profileId ?? items[0].profileName ?? 'profile'), level: 'warn', ...scopeOf(items[0]),
    title: scopedTitle(items, 'video tanpa produk di akun keranjang kuning'),
    body: `${list(items.map(item => item.title))}: brief ${profileLabel(items[0])} tidak memilih produk, jadi tayang tanpa keranjang kuning. Pilih produknya di Draft bila video ini untuk jualan.`, href: '/dashboard/content', action: 'Buka Draft' });

  if (input.backupAt !== undefined && now - (input.upSince ?? 0) > 2 * HOUR && (input.backupAt === null || now - input.backupAt > 48 * HOUR))
    add({ key: 'backup-stale', level: 'warn', scope: 'shared', title: 'Server bersama: backup database tidak berjalan',
      body: input.backupAt === null ? 'Belum ada salinan harian database di server. Periksa ruang disk dan folder asko-backup di VPS.'
        : `Salinan database terakhir dibuat ${Math.round((now - input.backupAt) / (24 * HOUR))} hari lalu. Periksa ruang disk dan folder asko-backup di VPS.`,
      href: '/dashboard/review', action: 'Lihat CCTV' });

  out.push(...maintenanceBlockers(input.maintenance ?? [], now, affected(queue)));
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'urgent' ? -1 : 1));
}

const MAINTENANCE_REPORT_MS = 24 * HOUR;
const wib = (at: number) => new Date(at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB';
const LAYAR = /tiktok|flow|chrome|jendela/i;
export function maintenanceBlockers(reports: MaintenanceReport[], now: number, affectedProfiles = ''): Blocker[] {
  const out: Blocker[] = [];
  const seen = new Set<string>();
  for (const report of reports) {
    const machine = typeof report.machine === 'string' ? report.machine.slice(0, 60) : '';
    const where = machine ? ` (${machine})` : '';
    const fix = (id: string) => LAYAR.test(id) ? { href: '/dashboard/layar' + (machine ? '?machine=' + encodeURIComponent(machine) : ''), action: 'Lihat layar' } : { href: '/dashboard/review', action: 'Lihat CCTV' };
    const failed = [...(report.items ?? []).filter(item => item.state === 'failed').map(item => ({ ...item, at: report.at ?? undefined })),
      ...(report.events ?? []).filter(event => event.state === 'failed' && now - Date.parse(event.at) <= MAINTENANCE_REPORT_MS)];
    for (const item of failed) {
      const key = 'maintenance-failed:' + machine + ':' + item.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const at = Date.parse(item.at ?? '');
      out.push({ key, level: 'urgent', push: true, scope: 'shared', title: `Mesin bersama${where}: ${item.label} belum beres`,
        body: [item.note?.trim().replace(/\.*$/, '.'), affectedProfiles ? `Profil terdampak: ${affectedProfiles}.` : '', Number.isFinite(at) ? `Diperiksa ${wib(at)}.` : '', 'Perbaikan dicoba lagi otomatis.'].filter(Boolean).join(' '), ...fix(item.id) });
    }
    for (const event of report.events ?? []) {
      const at = Date.parse(event.at);
      if ((event.state !== 'repaired' && event.state !== 'adapted') || !Number.isFinite(at) || now - at > MAINTENANCE_REPORT_MS) continue;
      // A later failure of the same thing is what counts.
      if (seen.has('maintenance-failed:' + machine + ':' + event.id)) continue;
      out.push({ key: `maintenance-done:${machine}:${event.id}:${at}`, level: 'warn', push: true, notify: true, report: true, scope: 'shared',
        title: `Mesin bersama${where}: ${event.label} ${event.state === 'adapted' ? 'disesuaikan otomatis' : 'sudah diperbaiki otomatis'}`,
        body: `${event.note} ${wib(at)}.`, ...fix(event.id) });
    }
  }
  return out;
}
