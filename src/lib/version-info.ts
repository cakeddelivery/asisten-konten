// "Versi & pembaruan" for the owner (2026-12-19): Cak asked where he can
// check the newest connector version himself, without waiting for anyone.
// The data already existed (bundle release/brief/hash on the server, each
// machine's release/brief/update lane/report time) but was buried in a
// folded "Detail teknis versi" and one long small-print line per machine.
// This module turns it into plain rows the status panel and the connector
// screen both show up front, including WHY a machine has not risen yet.

export type ConnectorBundleInfo = {
  release?: number | null;
  hash?: string | null;
  briefVersion?: string | null;
};

export type WebVersionInfo = {
  /** Short git commit of the running web build, or null when unknown. */
  commit: string | null;
  /** Where the commit came from, so an unknown is never dressed as known. */
  commitSource: 'env' | 'git' | 'unknown';
  /** Newest connector release the server offers for auto-update. */
  connectorRelease: number | null;
  briefVersion: string | null;
  bundleHash: string | null;
};

export type MachineVersionInput = {
  machine: string;
  fresh?: boolean;
  reportedAt?: number;
  version?: string;
  release?: number;
  briefVersion?: string;
  busy?: boolean;
  update?: { state?: string; at?: string; fromRelease?: number; toRelease?: number; note?: string } | null;
};

export type MachineVersionRow = {
  machine: string;
  /** "VPS", "Desktop (PC Windows)", or the machine name itself. */
  label: string;
  release: number | null;
  briefVersion: string | null;
  hash: string | null;
  /** Latest release on the server this machine is compared against. */
  latestRelease: number | null;
  state: 'latest' | 'behind' | 'stale' | 'unknown';
  badge: string;
  /** Report time in owner words, e.g. "laporan 09.42 WIB (baru saja)". */
  reportedText: string;
  /** Why it has not risen yet (or that it already has). Never empty. */
  reason: string;
};

const isVps = (machine: string) => /^(VM-|vps)/i.test(machine) || /vps/i.test(machine);
const isDesktop = (machine: string) => /^DESKTOP-/i.test(machine) || /desktop/i.test(machine);

export function machineLabel(machine: string): string {
  if (isVps(machine)) return `VPS (${machine})`;
  if (isDesktop(machine)) return `Desktop / PC Windows (${machine})`;
  return machine;
}

export function reportedAtText(reportedAt?: number, now = Date.now()): string {
  if (typeof reportedAt !== 'number' || !Number.isFinite(reportedAt) || reportedAt <= 0)
    return 'waktu laporan tidak tercatat';
  const time = new Date(reportedAt).toLocaleTimeString('id-ID', {
    timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false,
  }).replace(':', '.');
  const minutes = Math.max(0, Math.round((now - reportedAt) / 60_000));
  const age = minutes < 2 ? 'baru saja'
    : minutes < 90 ? `${minutes} menit lalu`
    : minutes < 48 * 60 ? `${Math.round(minutes / 60)} jam lalu`
    : `${Math.round(minutes / 1440)} hari lalu`;
  return `laporan terakhir ${time} WIB (${age})`;
}

/**
 * Why this machine is (not) on the newest connector release, in owner
 * words. The update lane state wins when the connector reports one; a
 * connector too old to have a lane still gets its real reason (VPS waits
 * for maintenance/scan, PC Windows only rises via the installer), and a
 * stale report is named stale instead of being read as current.
 */
export function machineVersionRow(
  item: MachineVersionInput,
  bundle: ConnectorBundleInfo | undefined,
  now = Date.now(),
): MachineVersionRow {
  const latest = typeof bundle?.release === 'number' && bundle.release > 0 ? bundle.release : null;
  const release = typeof item.release === 'number' && item.release > 0 ? item.release : null;
  const briefVersion = item.briefVersion ?? null;
  const stale = item.fresh === false;
  const update = item.update;
  const to = update?.toRelease ?? latest;
  let state: MachineVersionRow['state'];
  let reason: string;
  if (release === null) {
    state = 'unknown';
    reason = 'connector belum melapor versinya (connector lama atau belum pernah melapor); '
      + (isDesktop(item.machine)
        ? 'perbarui lewat pemasang connector di PC Windows.'
        : 'tunggu laporan berikutnya, jangan restart berulang.');
  } else if (latest !== null && release >= latest) {
    state = stale ? 'stale' : 'latest';
    reason = stale
      ? `rilis ${release} sama dengan server, tetapi laporannya basi — versi sekarang di mesin belum terbukti.`
      : `sudah versi terbaru (rilis ${release}, sama dengan server).`;
  } else {
    state = stale ? 'stale' : 'behind';
    const target = to ? ` ke rilis ${to}` : '';
    switch (update?.state) {
      case 'checking':
        reason = `sedang memeriksa pembaruan connector${target}…`; break;
      case 'downloading':
        reason = `sedang mengunduh pembaruan connector${target}…`; break;
      case 'restarting':
        reason = `pembaruan connector${target} terpasang; dimulai ulang otomatis.`; break;
      case 'waiting_idle':
        reason = `pembaruan connector${target} menunggu pekerjaan (render/posting) selesai, lalu dimulai ulang otomatis.`; break;
      case 'failed':
        reason = `pembaruan connector gagal${update.note ? ': ' + update.note : ''}; dicoba lagi otomatis, jangan restart berulang.`; break;
      case 'diverged':
        reason = 'versi connector berbeda dari server pada rilis yang sama; perlu pemasangan ulang.'; break;
      case 'off':
        reason = 'pembaruan otomatis tidak aktif di mesin ini; pasang ulang connector untuk naik versi.'; break;
      case 'current':
        // Lane says current but the release lags the bundle: the lane last
        // checked before this deploy. Say so instead of claiming latest.
        reason = `cek pembaruan terakhir bilang versi terbaru, tetapi server kini menawarkan rilis ${latest}; `
          + (isDesktop(item.machine)
            ? 'PC Windows naik lewat pemasang connector (manual).'
            : 'VPS mengambilnya pada cek pembaruan berikutnya (tiap ±5 menit).');
        break;
      default:
        reason = isDesktop(item.machine)
          ? `PC Windows tidak auto-update: unduh pemasang connector untuk naik${target}. Produksi tidak bergantung PC ini (VPS fallback).`
          : `pembaruan otomatis VPS menunggu perawatan/scan selesai${target} (jangan restart berulang).`;
    }
    if (stale) reason += ' Laporan mesin ini basi, jadi keadaan sekarang belum terbukti.';
  }
  const badge = state === 'latest' ? 'Versi terbaru'
    : state === 'behind' ? 'Belum naik'
    : state === 'stale' ? 'Laporan basi'
    : 'Versi belum terbaca';
  return {
    machine: item.machine,
    label: machineLabel(item.machine),
    release,
    briefVersion,
    hash: item.version ?? null,
    latestRelease: latest,
    state,
    badge,
    reportedText: reportedAtText(item.reportedAt, now),
    reason,
  };
}

/** Rows for every machine that is not retired (>7 days silent). */
export function machineVersionRows(
  machines: readonly MachineVersionInput[] | undefined,
  bundle: ConnectorBundleInfo | undefined,
  now = Date.now(),
): MachineVersionRow[] {
  return (machines ?? [])
    .filter(item => !(item.fresh === false && typeof item.reportedAt === 'number'
      && now - item.reportedAt > 7 * 86_400_000))
    .map(item => machineVersionRow(item, bundle, now));
}

export function webVersionText(web: WebVersionInfo | undefined): string {
  if (!web) return 'Versi web belum terbaca.';
  const commit = web.commit ? `commit ${web.commit}` : 'commit tidak tercatat di server';
  const release = web.connectorRelease ? `connector terbaru di server rilis ${web.connectorRelease}` : 'rilis connector server tidak tercatat';
  const brief = web.briefVersion ? `brief ${web.briefVersion}` : 'brief tidak tercatat';
  return `Web Asiko: ${commit} · ${release} · ${brief}${web.bundleHash ? ` · hash bundle ${web.bundleHash}` : ''}.`;
}
