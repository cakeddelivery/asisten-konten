// View-model popup status produksi mode lane azka (keputusan Cak
// 2026-12-25): clean di HP. Mesin/lane yang tidak aktif (render Flow
// VPS/PC off, Desktop basi, mesin lama) tidak ditampilkan sama sekali;
// kegagalan lama tidak jadi blok merah panjang. Yang tampil: status
// utama satu baris, lane azka + scene hari ini, connector posting
// TikTok yang segar, antrean/stok Diana, jadwal berikutnya, dan satu
// alasan menunggu bahasa polos. Detail teknis masuk lipatan chevron
// di komponen. Murni: tanpa DB/jam sendiri, bisa dites.

export type AzkaAccountView = {
  aktif: boolean; paket?: string; berlakuSampai?: number; sibuk?: boolean;
  sumberProses?: string; namaKunci?: string;
  hariIni?: { total: number; sukses: number; gagal: number; proses: number };
};
export type AzkaLaneView = {
  enabled: boolean; healthy: boolean; detail: string;
  todayScenes: number; updatedAt: number;
  // Status akun API resmi azka (cache server 45 dtk) + turunan ASIKO:
  // scene terpakai vs rem harian dan perkiraan sisa kapasitas.
  account?: AzkaAccountView;
  dailyCap?: number;
  capacityLeftScenes?: number;
  estimatedVideosLeft?: number;
};
export type AzkaQueueItem = {
  scheduledAt: string; state: string; reason?: string | null;
  title?: string; profileName?: string; account?: string; retry?: boolean;
  // Safe stored diagnosis (visible UI words only, masked server-side).
  detail?: string;
};
export type AzkaMachine = { machine: string; fresh?: boolean; busy?: boolean; reportedAt?: number };
export type AzkaStatusInput = {
  azka?: AzkaLaneView;
  queue?: AzkaQueueItem[];
  machines?: AzkaMachine[];
  worker?: { posting?: boolean };
};
export type AzkaStatusView = {
  headline: string;
  chip: string;
  tone: 'ok' | 'busy' | 'warn';
  laneLine: string;
  packageLine: string | null;
  packageWarn: boolean;
  todayLine: string | null;
  keyLine: string | null;
  postingLine: string;
  stockLine: string;
  nextLine: string;
  waitingLine: string | null;
  visibleMachines: AzkaMachine[];
  failedCount: number;
  skippedCount: number;
  heldCount: number;
};

const wibDay = (at: number) =>
  new Date(at + 7 * 3600_000).toISOString().slice(0, 10);
const wibClock = (at: number) =>
  new Date(at).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta', weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).replace(':', '.') + ' WIB';
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export function azkaStatusView(status: AzkaStatusInput | undefined, now = Date.now()): AzkaStatusView {
  const lane = status?.azka;
  const queue = status?.queue ?? [];
  // Hanya connector posting yang melapor segar yang tampil. Mesin basi/
  // lama disembunyikan total, bukan dilipat memenuhi layar.
  const visibleMachines = (status?.machines ?? []).filter(machine => machine.fresh === true);
  const rendering = queue.some(item => item.state === 'rendering')
    || lane?.account?.sibuk === true;
  const posting = status?.worker?.posting === true || queue.some(item => item.state === 'posting');
  const laneStale = !lane || now - lane.updatedAt > 10 * 60_000;
  const laneDown = !lane?.healthy || laneStale;

  const heldCount = queue.filter(item => item.state === 'post_failed' && item.reason === 'qc_failed').length;
  const failedCount = queue.filter(item => item.state === 'failed'
    || (item.state === 'post_failed' && item.reason !== 'qc_failed')).length;
  const skippedCount = queue.filter(item => item.state === 'skipped').length;

  const headline = laneDown ? 'Mesin azka perlu perhatian'
    : posting ? 'Sedang posting ke TikTok'
    : rendering ? 'Azka sedang membuat video'
    : queue.some(item => ['queued', 'ready', 'not_queued'].includes(item.state))
      ? 'Produksi azka jalan'
      : 'Stok kosong, autopilot mengisi';
  const tone = laneDown ? 'warn' as const : posting || rendering ? 'busy' as const : 'ok' as const;
  const chip = laneDown ? 'Azka perlu perhatian'
    : posting ? 'Memposting ke TikTok'
    : rendering ? 'Azka sibuk'
    : 'Produksi azka jalan';

  const sceneText = lane?.dailyCap
    ? `scene ${lane.todayScenes}/${lane.dailyCap}`
      + (typeof lane.estimatedVideosLeft === 'number'
        ? ` · perkiraan sisa ±${lane.estimatedVideosLeft} video` : '')
    : `${lane?.todayScenes ?? 0} scene hari ini`;
  const laneLine = oneLine(laneDown
    ? `Lane azka belum sehat · ${sceneText}`
    : `Lane azka ${rendering ? 'sibuk' : 'sehat'} · ${sceneText}`);
  // Paket azka + hitung mundur masa berlaku; peringatan jelas <12 jam.
  const account = lane?.account;
  const leftMs = account?.berlakuSampai ? account.berlakuSampai - now : undefined;
  const packageWarn = leftMs !== undefined && leftMs < 12 * 3600_000;
  const countdown = leftMs === undefined ? ''
    : leftMs <= 0 ? 'sudah berakhir'
    : leftMs >= 24 * 3600_000
      ? `sisa ${Math.floor(leftMs / 86_400_000)} hari ${Math.floor(leftMs % 86_400_000 / 3600_000)} jam`
      : leftMs >= 3600_000
        ? `sisa ${Math.floor(leftMs / 3600_000)} jam ${Math.floor(leftMs % 3600_000 / 60_000)} mnt`
        : `sisa ${Math.max(1, Math.round(leftMs / 60_000))} mnt`;
  const packageLine = account
    ? oneLine(`${account.paket ?? 'Paket azka'}${account.aktif ? '' : ' (tidak aktif)'}`
      + (countdown ? ` · ${countdown}` : '')
      + (account.berlakuSampai ? ` · sampai ${wibClock(account.berlakuSampai)}` : ''))
    : null;
  const todayLine = account?.hariIni
    ? oneLine(`Hari ini ${account.hariIni.sukses} sukses · ${account.hariIni.gagal} gagal`
      + ` · ${account.hariIni.proses} proses · total ${account.hariIni.total}`)
    : null;
  const keyLine = account && (account.namaKunci || account.sumberProses)
    ? oneLine([account.namaKunci ? `Kunci: ${account.namaKunci}` : '',
        account.sumberProses ? `sumber proses: ${account.sumberProses}` : '']
        .filter(Boolean).join(' · '))
    : null;
  const postingLine = oneLine(posting
    ? `Posting TikTok berjalan${visibleMachines.length ? ' · ' + visibleMachines.map(machine => machine.machine).join(', ') : ''}`
    : visibleMachines.length
      ? `Posting TikTok siap · ${visibleMachines.map(machine => machine.machine).join(', ')}`
      : 'Connector posting TikTok belum melapor segar');

  // Stok Diana (5 slot/hari): siap + antre + slot hari ini terisi.
  const diana = queue.filter(item => item.account === '@diana.livina' || item.profileName === 'Diana');
  const stock = diana.length ? diana : queue;
  const ready = stock.filter(item => item.state === 'ready').length;
  const queued = stock.filter(item => ['queued', 'rendering', 'not_queued'].includes(item.state)).length;
  const todaySlots = new Set(stock
    .filter(item => !['skipped', 'failed', 'post_failed'].includes(item.state)
      && wibDay(Date.parse(item.scheduledAt)) === wibDay(now))
    .map(item => item.scheduledAt)).size;
  const stockLine = oneLine(
    `${diana.length ? 'Stok Diana' : 'Stok'}: ${ready} siap · ${queued} antre`
    + (diana.length ? ` · slot hari ini ${Math.min(todaySlots, 5)}/5` : ''));

  const next = queue
    .filter(item => ['queued', 'rendering', 'ready', 'not_queued', 'posting'].includes(item.state)
      && Date.parse(item.scheduledAt) >= now - 30 * 60_000)
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0];
  const nextLine = oneLine(next
    ? `Berikutnya ${wibClock(Date.parse(next.scheduledAt))}${next.title ? ' · ' + next.title : ''}`
    : 'Berikutnya belum ada jadwal');

  // Keranjang kuning tertahan tampilan TikTok: tampilkan diagnosis aman
  // yang tersimpan (tombol/kolom terlihat), bukan hanya hitungan gagal —
  // snapshot itu dulu tersimpan tapi tidak pernah terbaca owner
  // (live 2026-12-25, panel merah kolom cari produk).
  const productUi = queue.find(item =>
    (item.reason ?? '').startsWith('ui_changed_product')
    || (item.detail ?? '').includes('tampilan terlihat'));
  const productUiLine = productUi
    ? oneLine('Keranjang kuning belum terpasang: kolom cari produk di TikTok Studio belum dikenali, '
      + 'video ditahan (tidak diposting tanpa keranjang kuning) dan dicoba lagi otomatis'
      + (productUi.detail ? ' · ' + productUi.detail.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
          .replace(/\d{9,}/g, '[angka]') : '')).slice(0, 640)
    : null;

  // Satu alasan menunggu, bahasa polos. Kegagalan lama cukup hitungan,
  // bukan daftar judul merah.
  const waitingLine = laneDown
    ? oneLine(lane?.detail || 'Worker lane azka belum melapor sejak server menyala.')
    : packageWarn
      ? 'Paket azka berakhir kurang dari 12 jam lagi — perpanjang supaya produksi tidak berhenti'
    : heldCount
      ? `${heldCount} video ditahan QC — tonton dulu, lalu setujui`
      : queue.some(item => item.reason === 'proof_pending')
        ? 'Menunggu bukti tayang dari TikTok'
        : queue.some(item => item.state === 'ready'
            && ['schedule_retry', 'schedule_unavailable'].includes(item.reason ?? ''))
          ? 'Menunggu penjadwalan TikTok, dicoba lagi otomatis'
          : productUiLine
            ? productUiLine
          : queue.some(item => ['cart_unavailable', 'shop_creator_disconnected'].includes(item.reason ?? ''))
            ? 'Keranjang kuning belum bisa dipasang, video ditahan'
            : !visibleMachines.length && ready > 0
              ? 'Video siap menunggu connector posting melapor segar'
              : failedCount
                ? `${failedCount} video gagal — lihat detail teknis untuk coba lagi`
                : null;

  return {
    headline, chip, tone, laneLine, packageLine, packageWarn, todayLine, keyLine,
    postingLine, stockLine, nextLine,
    waitingLine, visibleMachines, failedCount, skippedCount, heldCount,
  };
}
