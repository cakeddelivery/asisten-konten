// WHAT STOPS PRODUCTION, checked from the same facts on the server (push to the owner's phone) and in the dashboard
// (the red "Perlu tindakan segera" banner). Pure: no database, no clock of its own, so it can run anywhere and be
// tested. Each blocker says what is wrong, what it holds up, and where to fix it.
//
// "urgent": a video will not be made or posted unless someone acts (PC off before a due video, no Flow credit, a
// post that stopped, Autopilot that cannot write, a TikTok Shop sign-in about to run out...).
// "warn": production still runs, but something should be looked at (a held video, a slow render, a product that has
// no TikTok Shop ID for its yellow cart).

import { failCode, failName } from './fail-code';

export type HealthQueueItem = { draftId: string; scheduledAt: string; state: string; reason: string | null; retry?: boolean; detail?: string; title?: string };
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
  autopilotDiagnostics?: Record<string, { code: string; account: string; profiles: string[]; detail: string }>;
  drafts?: { count: number; cap: number };
  // TikTok Shop creators: when their sign-in (refresh token) runs out.
  shop?: { username: string; refreshUntil: number }[];
  // Videos of the next two days posted with the yellow cart whose product has no TikTok Shop ID.
  cartGaps?: string[];
  // Yellow-cart videos of the next two days whose brief has no product at all (posted without a cart).
  cartless?: string[];
  // Accounts signed out of a connector window (connector statusPayload `signedOut`): TikTok stops posting for that
  // account, a Flow account stops rendering. Already filtered by the server (signed in elsewhere, too old).
  signedOut?: { kind: 'tiktok' | 'flow'; account: string; machine?: string; since?: string }[];
  // When the newest daily database copy was made (lib/db-backup); null when there is none. Undefined: not known.
  backupAt?: number | null;
  // How long the server has been running, so a fresh install is not told off for having no copy yet.
  upSince?: number;
  // The maintenance agents' reports (connector/maintenance.mjs on each machine, lib/server-maintenance on the server).
  maintenance?: MaintenanceReport[];
};
export type MaintenanceItem = { id: string; label: string; state: 'ok' | 'repaired' | 'adapted' | 'failed'; note: string };
export type MaintenanceReport = { machine?: string; at?: string | null; items?: MaintenanceItem[]; events?: (MaintenanceItem & { at: string })[] };
export type Blocker = { key: string; level: 'urgent' | 'warn'; title: string; body: string; href: string; action: string;
  // False when lib/notifier already pushes this one with its own wording.
  push: boolean;
  // A warning that still goes to the owner's phone (urgent ones always do).
  notify?: boolean;
  // A report of the maintenance agent: something it repaired or adapted by itself. Shown on the Beranda in its own
  // panel and told to the phone once; nothing to do.
  report?: boolean };

const QUIET = new Set(['no_profile', 'insufficient_credits', 'flow_not_ready', 'flow_unreachable', 'flow_ui_changed', 'flow_usage_limit', 'not_ready_to_render', 'delivery_pending', 'render_interrupted']);
export const OFFLINE_AFTER_MS = 10 * 60_000;
const HOUR = 3600_000;
const short = (text: string | undefined) => (text ?? 'Video').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Video';
const list = (titles: (string | undefined)[]) => {
  const names = [...new Set(titles.map(short))];
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ` dan ${names.length - 3} lainnya` : '');
};
const PENDING = new Set(['queued', 'rendering']);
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
  const out: Blocker[] = [];
  const add = (blocker: Omit<Blocker, 'push'> & { push?: boolean }) => out.push({ push: true, ...blocker });
  const future = (item: HealthQueueItem) => Date.parse(item.scheduledAt) > now;
  const dueWithin = (item: HealthQueueItem, ms: number) => Date.parse(item.scheduledAt) - now < ms;
  // Videos that still need the PC: waiting for a render, rendering, or about to be queued.
  const needsPc = queue.filter(item => PENDING.has(item.state) || item.state === 'not_queued' && item.reason === 'waiting_scheduler');

  // 1. The server's own scheduler (every 5 seconds) must be running, or nothing is queued at all.
  if (input.scheduler) {
    const { lastRun, error } = input.scheduler;
    if (error === 'workspace_unreadable') add({ key: 'scheduler-unreadable', level: 'urgent', title: 'Penjadwal tidak bisa membaca data',
      body: 'Server tidak bisa membaca ruang kerja, jadi tidak ada video yang masuk antrean. Periksa kunci penyimpanan dan database di VPS.', href: '/dashboard/review', action: 'Lihat CCTV' });
    else if (lastRun === null || now - lastRun > 2 * 60_000) add({ key: 'scheduler-stopped', level: 'urgent', title: 'Penjadwal produksi berhenti',
      body: 'Server tidak memasukkan video ke antrean sejak ' + (lastRun === null ? 'menyala' : Math.round((now - lastRun) / 60_000) + ' menit lalu') + '. Mulai ulang layanan Asiko di VPS.', href: '/dashboard/review', action: 'Lihat CCTV' });
  }

  // 2. PC or connector off while videos are due in the next 6 hours.
  const offline = input.lastReportAt === null || now - input.lastReportAt > OFFLINE_AFTER_MS;
  const dueSoon = needsPc.filter(item => future(item) && dueWithin(item, 6 * HOUR));
  if (offline && dueSoon.length) add({ key: 'pc-offline', level: 'urgent', push: false, title: 'PC atau connector mati',
    body: `${dueSoon.length} video tayang dalam 6 jam (${list(dueSoon.map(item => item.title))}) belum bisa dirender. Nyalakan PC dan Asiko Connector.`,
    href: 'asiko-connector://start', action: 'Nyalakan connector' });

  // 3. Google Flow: no account, or no credit left, while videos wait for a render in the next day.
  const nextDay = needsPc.filter(item => dueWithin(item, 24 * HOUR));
  if (!offline && nextDay.length && input.credits) {
    const known = input.credits.filter((value): value is number => typeof value === 'number');
    if (!input.credits.length) add({ key: 'flow-no-account', level: 'urgent', title: 'Belum ada akun Google Flow di connector',
      body: `Connector menyala tapi tidak ada akun Flow yang login, jadi ${nextDay.length} video tidak bisa dirender. Login Google di jendela Flow connector.`, href: '/dashboard/settings#flow', action: 'Buka Google Flow' });
    else if (known.length === input.credits.length && known.every(value => value <= 0)) add({ key: 'flow-no-credit', level: 'urgent', title: 'Kredit Google Flow habis',
      body: `Semua akun Flow tidak punya kredit; ${nextDay.length} video dalam 24 jam akan tertunda. Tambah akun Flow atau tunggu kredit diisi ulang.`, href: '/dashboard/settings#flow', action: 'Cek kredit Flow' });
  }
  // 4. Per video: stopped posts, failed renders, held videos, videos stuck on their way out.
  const failedRenders = queue.filter(item => item.state === 'failed' && item.retry);
  // The connector's last problem, in words, only when no other notice already covers it: a failed video has its own
  // notice, and readiness problems (no credit, Flow not ready) are retried by themselves and shown on each video.
  const code = failCode(input.workerError);
  if (!offline && code && needsPc.length && !failedRenders.length && !QUIET.has(code) && !code.startsWith('posting: ')) add({ key: 'worker-error', level: 'warn',
    title: 'Connector melaporkan masalah', body: failName(code).slice(0, 160), href: '/dashboard/review', action: 'Lihat CCTV' });
  if (failedRenders.length) add({ key: 'render-failed', level: 'urgent', push: false, title: `${failedRenders.length} render gagal`,
    body: `${list(failedRenders.map(item => item.title))} gagal dibuat. Tekan Coba lagi di bawah video itu untuk merender ulang (memakai kredit Flow lagi).`, href: '/dashboard?pc=1', action: 'Lihat video' });
  // A yellow-cart video whose cart cannot be attached is held, never posted without it: the owner fixes the product.
  const CART = new Set(['cart_unavailable', 'shop_creator_disconnected']);
  const noCart = queue.filter(item => item.state === 'post_failed' && CART.has(item.reason ?? ''));
  if (noCart.length) add({ key: 'cart-held', level: 'urgent', push: false, title: `${noCart.length} video ditahan: keranjang kuning tidak bisa dipasang`,
    body: noCart.some(item => item.reason === 'shop_creator_disconnected')
      ? `${list(noCart.map(item => item.title))} belum diposting karena akun TikTok Shop profilnya tidak tersambung. Sambungkan ulang, lalu tekan Coba posting lagi.`
      : `${list(noCart.map(item => item.title))} belum diposting karena ID produk TikTok Shop tidak ditemukan. Isi ID produk (angka 17…) di menu Produk, lalu tekan Coba posting lagi.`,
    href: noCart.some(item => item.reason === 'shop_creator_disconnected') ? '/dashboard/settings#tiktok-shop' : '/dashboard/catalog',
    action: noCart.some(item => item.reason === 'shop_creator_disconnected') ? 'Sambungkan TikTok Shop' : 'Buka Produk' });
  const stopped = queue.filter(item => item.state === 'post_failed' && item.reason !== 'qc_failed' && !CART.has(item.reason ?? ''));
  if (stopped.length) add({ key: 'post-stopped', level: 'urgent', push: false, title: `${stopped.length} posting TikTok berhenti`,
    body: `${list(stopped.map(item => item.title))} sudah jadi tapi belum tayang. Sebabnya dan tombol “Coba posting lagi” ada di Beranda, di bawah peringatan ini.`, href: '/dashboard', action: 'Buka Beranda' });
  const held = queue.filter(item => item.state === 'post_failed' && item.reason === 'qc_failed');
  if (held.length) add({ key: 'held', level: 'warn', push: false, title: `${held.length} video ditahan cek visual`,
    body: `${list(held.map(item => item.title))}: tonton dulu, lalu tekan Setujui & posting.`, href: '/dashboard?pc=1', action: 'Tonton video' });
  const stuckPosting = queue.filter(item => item.state === 'posting' && now - Date.parse(item.scheduledAt) > 90 * 60_000);
  if (stuckPosting.length) add({ key: 'posting-stuck', level: 'urgent', title: 'Posting macet',
    body: `${list(stuckPosting.map(item => item.title))} sudah lebih dari 90 menit dalam proses posting. Periksa jendela Chrome connector atau TikTok Studio.`, href: '/dashboard?pc=1', action: 'Lihat video' });
  const readyLate = queue.filter(item => item.state === 'ready' && now - Date.parse(item.scheduledAt) > 45 * 60_000);
  if (readyLate.length) add({ key: 'ready-late', level: 'urgent', title: 'Video siap tapi belum diposting',
    body: `${list(readyLate.map(item => item.title))} sudah jadi, tapi lewat jadwal tanpa diposting${readyLate[0].reason ? ' (' + readyLate[0].reason + ')' : ''}. Periksa akun TikTok dan pekerja posting.`, href: '/dashboard?pc=1', action: 'Lihat video' });
  const slow = queue.filter(item => item.state === 'rendering' && now - Date.parse(item.scheduledAt) > HOUR);
  if (slow.length) add({ key: 'render-late', level: 'warn', title: 'Render melewati jadwal',
    body: `${list(slow.map(item => item.title))} masih dirender lebih dari 1 jam setelah jadwalnya. Video akan dipindah ke jam posting berikutnya.`, href: '/dashboard/review', action: 'Lihat CCTV' });

  // 5. Videos that will never be made: no TikTok account, production off...
  const waiting = new Map<string, HealthQueueItem[]>();
  for (const item of queue) if (item.state === 'not_queued' && item.reason && waitNames[item.reason] && future(item)) waiting.set(item.reason, [...(waiting.get(item.reason) ?? []), item]);
  for (const [reason, items] of waiting) add({ key: 'not-queued:' + reason, level: 'urgent', title: `${items.length} video tidak akan diproduksi`,
    body: `${list(items.map(item => item.title))}: ${waitNames[reason]}.`, href: waitFix[reason][0], action: waitFix[reason][1] });

  // 6. Autopilot and the content quota.
  for (const [accountId, code] of Object.entries(input.autopilotProblems ?? {})) {
    const text = autopilotText[code];
    const diagnostic = input.autopilotDiagnostics?.[accountId];
    if (text) add({ key: 'autopilot:' + code + ':' + (diagnostic?.account ?? accountId), level: text[0] as Blocker['level'], title: text[1],
      body: diagnostic?.detail ?? text[2], href: code === 'quota_full' ? '/dashboard/content' : code === 'no_business_profile' ? '/dashboard/settings#profil' : '/dashboard/catalog',
      action: code === 'quota_full' ? 'Buka Draft' : code === 'no_business_profile' ? 'Buka Profil bisnis' : 'Buka Produk' });
  }
  if (input.drafts && input.drafts.count >= input.drafts.cap - 10 && !Object.values(input.autopilotProblems ?? {}).includes('quota_full'))
    add({ key: 'drafts-full', level: input.drafts.count >= input.drafts.cap ? 'urgent' : 'warn', title: 'Kuota konten hampir penuh',
      body: `${input.drafts.count} dari ${input.drafts.cap} konten terpakai. Konten lama yang sudah tayang dibersihkan otomatis; bila tetap penuh, hapus draft yang tidak dipakai.`, href: '/dashboard/content', action: 'Buka Draft' });

  // 7. Yellow cart: TikTok Shop sign-in running out, products without a Shop ID.
  for (const creator of input.shop ?? []) {
    const left = creator.refreshUntil - now;
    if (left > 7 * 24 * HOUR) continue;
    const name = creator.username ? '@' + creator.username : 'TikTok Shop';
    add({ key: 'shop-expiry:' + (creator.username || 'shop'), level: left < 3 * 24 * HOUR ? 'urgent' : 'warn',
      title: left <= 0 ? `Sambungan TikTok Shop ${name} kedaluwarsa` : `Sambungan TikTok Shop ${name} segera habis`,
      body: left <= 0 ? 'Video dengan keranjang kuning tidak bisa diposting lewat TikTok Shop. Sambungkan ulang sekarang.'
        : `Berakhir dalam ${Math.max(1, Math.round(left / (24 * HOUR)))} hari. Sambungkan ulang agar keranjang kuning tetap terpasang.`,
      href: '/dashboard/settings#tiktok-shop', action: 'Sambungkan ulang' });
  }
  const since = (value?: string) => { const at = Date.parse(value ?? ''); return Number.isFinite(at) ? ' sejak ' + new Date(at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' : ''; };
  const where = (machine?: string) => machine ? ` (${machine})` : '';
  for (const item of input.signedOut ?? []) {
    if (item.kind === 'tiktok') add({ key: 'signed-out:tiktok:' + item.account.toLowerCase(), level: 'urgent', title: `TikTok @${item.account} keluar dari jendela connector`,
      body: `TikTok @${item.account} tidak lagi login di jendela Chrome connector${where(item.machine)}${since(item.since)}, jadi videonya tidak bisa diposting. Buka Lihat layar → TikTok lalu login lagi (atau selesaikan “Verify it's really you” dengan aplikasi TikTok di HP).`,
      href: '/dashboard/layar?for=tiktok' + (item.machine ? '&machine=' + encodeURIComponent(item.machine) : ''), action: 'Login TikTok' });
    else add({ key: 'signed-out:flow:' + item.account.toLowerCase(), level: 'warn', notify: true, title: `Akun Flow ${item.account} keluar dari jendela connector`,
      body: `${item.account} tidak lagi login di jendela Chrome connector${where(item.machine)}${since(item.since)}, jadi kreditnya tidak dipakai untuk render. Buka Lihat layar → Tambah akun Google (Flow) lalu login lagi. Bila memang sengaja dikeluarkan, abaikan saja: pesan ini hilang sendiri setelah 3 hari.`,
      href: '/dashboard/layar?for=flow' + (item.machine ? '&machine=' + encodeURIComponent(item.machine) : ''), action: 'Login Flow' });
  }
  if (input.cartGaps?.length) add({ key: 'cart-gap', level: 'warn', title: 'Keranjang kuning bisa tidak terpasang',
    body: `${list(input.cartGaps)}: produknya belum punya ID TikTok Shop. Asiko mencoba membaca ID dari tautannya saat posting; bila tidak ketemu, video ditahan. Isi ID produk (angka 17…) di menu Produk supaya pasti.`, href: '/dashboard/catalog', action: 'Buka Produk' });
  if (input.cartless?.length) add({ key: 'cart-none', level: 'warn', title: 'Video tanpa produk di akun keranjang kuning',
    body: `${list(input.cartless)}: briefnya tidak memilih produk, jadi tayang tanpa keranjang kuning. Pilih produknya di Draft bila video ini untuk jualan.`, href: '/dashboard/content', action: 'Buka Draft' });

  // 8. The daily database copy (made by the server itself).
  if (input.backupAt !== undefined && now - (input.upSince ?? 0) > 2 * HOUR && (input.backupAt === null || now - input.backupAt > 48 * HOUR))
    add({ key: 'backup-stale', level: 'warn', title: 'Backup database tidak berjalan',
      body: input.backupAt === null ? 'Belum ada salinan harian database di server. Periksa ruang disk dan folder asko-backup di VPS.'
        : `Salinan database terakhir dibuat ${Math.round((now - input.backupAt) / (24 * HOUR))} hari lalu. Periksa ruang disk dan folder asko-backup di VPS.`,
      href: '/dashboard/review', action: 'Lihat CCTV' });

  // 9. The maintenance agents: what they could not repair is urgent; what they repaired or adapted to by themselves in
  // the last day is reported (once to the phone).
  out.push(...maintenanceBlockers(input.maintenance ?? [], now));

  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'urgent' ? -1 : 1));
}

const MAINTENANCE_REPORT_MS = 24 * HOUR;
const wib = (at: number) => new Date(at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB';
const LAYAR = /tiktok|flow|chrome|jendela/i;
export function maintenanceBlockers(reports: MaintenanceReport[], now: number): Blocker[] {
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
      out.push({ key, level: 'urgent', push: true, title: `Agent perawatan gagal: ${item.label}${where}`,
        body: item.note + (Number.isFinite(at) ? ` Diperiksa ${wib(at)}.` : ''), ...fix(item.id) });
    }
    for (const event of report.events ?? []) {
      const at = Date.parse(event.at);
      if ((event.state !== 'repaired' && event.state !== 'adapted') || !Number.isFinite(at) || now - at > MAINTENANCE_REPORT_MS) continue;
      // A later failure of the same thing is what counts.
      if (seen.has('maintenance-failed:' + machine + ':' + event.id)) continue;
      out.push({ key: `maintenance-done:${machine}:${event.id}:${at}`, level: 'warn', push: true, notify: true, report: true,
        title: `Agent perawatan ${event.state === 'adapted' ? 'menyesuaikan diri' : 'berhasil memperbaiki'}: ${event.label}${where}`,
        body: `${event.note} ${wib(at)}.`, ...fix(event.id) });
    }
  }
  return out;
}
