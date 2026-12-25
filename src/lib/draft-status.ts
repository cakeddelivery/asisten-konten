// The ONE canonical draft status label (audit 2026-12-21). Draft/Jadwal
// read the canonical queue; CCTV Office used to read the raw latest
// render job, so the same draft could say "Render gagal" in CCTV while
// Draft said ready/posted (and vice versa). Every surface now labels a
// draft through draftStatusOf(queueItem, job): the queue item wins when
// present, the raw job only supplies billing/error detail, and a draft
// with neither says "Status belum terbaca" instead of inventing
// "Menunggu antrean". components/pc-status re-exports these names for
// its existing callers.
import { failCode, failName } from './fail-code';
import { RENDER_AHEAD_MS } from './render-ahead';

export type PcStateLike = 'wait' | 'off' | 'warn' | 'busy' | 'ok' | 'queue';

export type QueueItem = { draftId: string; scheduledAt: string; state: 'queued' | 'rendering' | 'ready' | 'posting' | 'posted' | 'post_failed' | 'failed' | 'not_queued' | 'skipped'; reason: string | null; retry?: boolean; detail?: string; title?: string; profileId?: string; profileName?: string; account?: string; suggest?: string[]; postingSince?: number | null; postingLeaseUntil?: number | null; autoRetry?: { kind: 'post' | 'schedule' | 'verify'; attempt: number; budget: number; nextAt?: number | null; owner?: boolean; waiting?: 'backoff' | 'due' | 'connector'; sinceAt?: number | null };
  render?: { renderedAt?: number | null; machine?: string | null; release?: number | null; hash?: string | null; briefVersion?: string | null }; proof?: { aiLabelAt?: number | null; contentCheckAt?: number | null; coverAt?: number | null; handedAt?: number | null; url?: string | null; proofAt?: number | null; productAt?: number | null; captionAt?: number | null; accountAt?: number | null; account?: string | null } };

export const postNames: Record<string, string> = {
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
  ui_changed_product_search: 'kolom cari produk di TikTok Studio belum dikenali, keranjang kuning belum terpasang; video ditahan dan dicoba lagi otomatis',
  ui_changed_product_next: 'tombol Next daftar produk di TikTok Studio berubah, keranjang kuning belum terpasang; video ditahan dan dicoba lagi otomatis',
  ui_changed_add_link: 'tombol Add link keranjang kuning di TikTok Studio berubah; video ditahan dan dicoba lagi otomatis',
  cart_unavailable: 'ditahan: ID produk TikTok Shop tidak ditemukan, keranjang kuning tidak bisa dipasang. Isi ID di Produk lalu coba posting lagi',
  shop_creator_disconnected: 'ditahan: akun TikTok Shop profil ini tidak tersambung, keranjang kuning tidak bisa dipasang',
  tiktok_window_missing: 'jendela Chrome akun ini tidak menyala', chrome_unreachable: 'Chrome connector tidak menjawab', cdp_unreachable: 'Chrome connector tidak menjawab',
};
export const postName = (code: string | null) => !code ? 'gagal' : postNames[code] ?? (code.startsWith('ui_changed_') ? 'halaman TikTok berubah (' + code.slice(11) + ')' : code);
const waitNames: Record<string, string> = {
  no_tiktok: 'belum ada akun TikTok untuk konten ini', tiktok_disconnected: 'akun TikTok konten ini sudah tidak tersambung', no_production: 'produksi akun TikTok ini belum diatur',
  production_off: 'produksi otomatis akun ini dimatikan', waiting_scheduler: 'masuk antrean sebentar lagi',
};

/** Why a queued video cannot be taken by a ready machine yet, in plain words. */
export function queueWaitReason(item: QueueItem, azka = false): string | null {
  const reason = item.reason ?? '';
  // Mode azka: alasan tunggu lama (storyboard/kredit Flow/mesin) bukan
  // alasan lagi — video antre dibuat azka, bukan tertahan gate lama.
  if (azka) {
    if (item.state === 'ready' && reason === 'schedule_retry') return 'menunggu penjadwalan TikTok dicoba lagi otomatis';
    if (item.state === 'ready' && reason === 'schedule_unavailable') return 'menunggu posting tepat pada jamnya (penjadwalan TikTok belum berhasil)';
    return null;
  }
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
/** "Akan tayang" card meta, honest about duration (2026-12-25): the card
 * used to print the brief's legacy duration next to a hard-coded
 * "720p azka", so an old 10-second brief read "10 detik · 720p azka" even
 * though the azka lane never delivers under 15 s (clip plan >= 15 and
 * deliver rejects azka_duration_below_15). A video the azka lane made (or
 * will make) is labelled with that floor; a protected older video made by
 * another machine keeps its own duration/resolution and is never
 * relabelled azka. */
export function upcomingMetaText(input: { briefDuration?: string | number | null; resolution?: string | null;
  azkaMode?: boolean; renderMachine?: string | null; existingVideo?: boolean }): string {
  const briefSeconds = Number(input.briefDuration) || 0;
  if (input.renderMachine === 'azka' || (input.azkaMode && !input.renderMachine && !input.existingVideo))
    return `${Math.max(15, briefSeconds)} detik · 720p azka`;
  return `${briefSeconds || '?'} detik · ${input.resolution ?? '360p'}`;
}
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

export function queueLabel(item: QueueItem | undefined, pc: PcStateLike, refill = '', azka = false) {
  if (!item) return undefined;
  if (item.state === 'failed' && !item.retry && waitingFor[failCode(item.reason)]) {
    if (azka) return { tone: 'warn', text: 'Antre dibuat azka · dicoba lagi otomatis' };
    const credits = ['no_profile', 'insufficient_credits'].includes(failCode(item.reason));
    return { tone: 'warn', text: waitingFor[failCode(item.reason)] + (credits && refill ? ` · terisi ulang ${refill}` : '') };
  }
  // Handed to TikTok's own scheduler (lib/tiktok-direct-queue): it is in TikTok Studio, not in Asiko any more.
  if (item.reason === 'proof_pending') return { tone: 'warn', text: 'Bukti link TikTok belum terverifikasi · dibuka dan dicocokkan otomatis (akun, caption, keranjang kuning, label AI), tidak diposting ulang' + autoRetryWaitingText(item) };
  if (item.state === 'ready' && item.reason === 'tiktok_scheduled') return { tone: 'ok', text: 'Terjadwal di TikTok ' + wibTime(item.scheduledAt) + proofText(item) + ' · lihat di TikTok Studio › Postingan › Terjadwal' };
  if (item.state === 'ready' && item.reason === 'schedule_retry') return { tone: 'busy', text: 'Video siap · penjadwalan TikTok dicoba lagi otomatis' + (item.detail ? ' (' + item.detail + ')' : '') + autoRetryWaitingText(item) + ' · tayang tetap ' + wibTime(item.scheduledAt) + ' · label AI + pengecekan konten diverifikasi saat upload' };
  if (item.state === 'ready' && item.reason === 'schedule_unavailable') return { tone: 'warn', text: 'Video siap · penjadwalan TikTok belum berhasil sesudah dicoba otomatis' + (item.detail ? ' (' + item.detail + ')' : '') + '; tetap diposting tepat pada jamnya' };
  if (item.state === 'ready' && item.reason === 'qc_regenerated') return { tone: 'busy', text: 'QC sistem membuat ulang video · posting otomatis dilanjutkan' };
  if (item.state === 'skipped') return { tone: 'warn', text: 'Dilewati (terlewat): ' + postName(item.reason) + (item.detail ? ' · ' + item.detail : '') };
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
  if (item.state === 'rendering') return { tone: 'busy', text: azka ? 'Sedang dibuat azka' : 'Sedang dirender' };
  // Rendering may start RENDER_AHEAD_MS before the post (a week); a post further away simply waits its turn.
  const renderFrom = Date.parse(item.scheduledAt) - RENDER_AHEAD_MS;
  if (item.state === 'queued' && renderFrom > Date.now()) return { tone: 'ok', text: (azka ? 'Dibuat azka mulai ' : 'Dirender mulai ') + new Date(renderFrom).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' };
  if (azka && item.state === 'queued') return { tone: 'warn', text: 'Antre dibuat azka' };
  if ((item.reason ?? '').startsWith('storyboard_'))
    return { tone: 'warn', text: 'Menunggu storyboard/QC scene' + (item.detail ? ': ' + item.detail : '') + ' — render belum jalan, kredit video belum dipakai' };
  if (item.state === 'queued' && item.reason === 'higher_priority_machine_available')
    return { tone: 'warn', text: 'Menunggu mesin prioritas (PC) mengambil render; VPS fallback bila PC tidak siap' };
  if (item.state === 'queued') return pc === 'off' ? { tone: 'bad', text: 'Menunggu connector menyala' } : pc === 'warn' ? { tone: 'warn', text: 'Menunggu Flow siap' } : { tone: 'warn', text: 'Antre render' + (item.reason ? ': menunggu ' + failName(item.reason).toLowerCase() : '') };
  if (item.state === 'failed') return { tone: 'bad', text: azka
    ? 'Gagal dibuat azka' + (item.retry ? ' · tekan “Coba lagi”' : '')
    : 'Gagal: ' + failName(item.reason) + (item.retry ? ' · tekan “Coba lagi”' : '') };
  return { tone: 'warn', text: 'Belum diproduksi: ' + (waitNames[item.reason ?? ''] ?? queueWaitReason(item, azka) ?? 'menunggu') };
}

export type DraftJobLike = {
  state?: string | null; error?: string | null;
  creditsCharged?: number | null;
  billing?: { account?: string; projectUrl?: string; charged?: number | null } | null;
};
export type DraftStatus = {
  /** Canonical queue state, or the raw job state when no queue item. */
  state: string;
  tone: 'ok' | 'warn' | 'bad' | 'busy';
  text: string;
  /** Where the label came from: canonical queue, raw job, or neither. */
  source: 'queue' | 'job' | 'unknown';
  /** Job error detail, only when it does not contradict the queue. */
  jobError?: string;
};

const azkaJobStateLabels: Record<string, { tone: DraftStatus['tone']; text: string }> = {
  queued: { tone: 'warn', text: 'Antre dibuat azka' },
  claimed: { tone: 'busy', text: 'Memulai pembuatan azka' },
  running: { tone: 'busy', text: 'Sedang dibuat azka' },
  failed: { tone: 'bad', text: 'Gagal dibuat azka' },
};
const jobStateLabels: Record<string, { tone: DraftStatus['tone']; text: string }> = {
  waiting: { tone: 'warn', text: 'Menunggu, dicoba lagi otomatis' },
  queued: { tone: 'warn', text: 'Dalam antrean render' },
  claimed: { tone: 'busy', text: 'Memulai render' },
  running: { tone: 'busy', text: 'Sedang dirender' },
  done: { tone: 'ok', text: 'Video siap' },
  failed: { tone: 'bad', text: 'Render gagal' },
  skipped: { tone: 'warn', text: 'Dilewati (terlewat)' },
};

/**
 * Canonical label for one draft. `queue` is the production-scheduler
 * queue item (the same row Draft/Jadwal show); `job` is the raw latest
 * connector render job. Queue present -> queue label wins and the job
 * contributes only its error when the queue itself is failed/waiting
 * (billing is read by the caller from the job directly). No queue and
 * no job -> "Status belum terbaca", never a guessed state.
 */
export function draftStatusOf(
  queue: QueueItem | undefined,
  job: DraftJobLike | undefined,
  pc: PcStateLike = 'ok',
  refill = '',
  azka = false,
): DraftStatus {
  if (queue) {
    const label = queueLabel(queue, pc, refill, azka)!;
    const jobError = job?.error && (queue.state === 'failed' || queue.state === 'post_failed')
      ? job.error : undefined;
    return { state: queue.state, tone: label.tone as DraftStatus['tone'],
      text: label.text, source: 'queue', ...(jobError ? { jobError } : {}) };
  }
  if (job?.state && jobStateLabels[job.state]) {
    const label = azka && azkaJobStateLabels[job.state] ? azkaJobStateLabels[job.state] : jobStateLabels[job.state];
    return { state: job.state, tone: label.tone,
      text: job.state === 'failed' && job.error && !azka
        ? `${label.text}: ${failName(job.error)}` : label.text,
      source: 'job', ...(job.error ? { jobError: job.error } : {}) };
  }
  return { state: 'unknown', tone: 'warn', text: 'Status belum terbaca', source: 'unknown' };
}
