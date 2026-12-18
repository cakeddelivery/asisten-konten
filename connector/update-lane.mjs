// The connector self-update lane (2026-12-18). It is deliberately NOT part
// of maintenance and NOT gated by the resource guard or the account scan:
// a VPS held for swap stayed on release 2026121803 while the fix for that
// very hold shipped in 2026121805, because the only update check queued
// behind maintenance/scan and a held-machine cooldown. The version check
// is one cheap GET; the download only happens for a newer release. The
// only things that wait are a render/post in flight and the owner using
// the window — restarting then would kill real work. Held, scanning and
// maintenance-busy never block it.

export const UPDATE_CHECK_EVERY_MS = 5 * 60_000;
export const UPDATE_RETRY_MS = 5 * 60_000;
export const UPDATE_BUSY_RETRY_MS = 30_000;

/**
 * What the update lane should do now.
 * @param {{autoUpdate?: boolean, hasServer?: boolean, busy?: boolean,
 *   held?: boolean, scanning?: boolean, maintenanceBusy?: boolean,
 *   restartPending?: boolean, now?: number, nextAt?: number}} [input]
 * @returns {{action: 'off'|'restart'|'wait_idle'|'wait_due'|'run', note: string}}
 */
export function updateLaneDecision({
  autoUpdate = false, hasServer = false, busy = false,
  held = false, scanning = false, maintenanceBusy = false,
  restartPending = false, now = Date.now(), nextAt = 0,
} = {}) {
  void held; void scanning; void maintenanceBusy; // never block the fix
  if (!autoUpdate || !hasServer) return { action: 'off', note: 'pembaruan otomatis tidak aktif di mesin ini' };
  if (restartPending) {
    return busy
      ? { action: 'wait_idle', note: 'pembaruan terpasang; connector dimulai ulang begitu pekerjaan selesai' }
      : { action: 'restart', note: 'pembaruan terpasang; connector dimulai ulang sekarang' };
  }
  if (busy) return { action: 'wait_idle', note: 'pembaruan menunggu render/posting selesai' };
  if (now < nextAt) return { action: 'wait_due', note: 'cek pembaruan berikutnya terjadwal' };
  return { action: 'run', note: 'cek pembaruan connector sekarang' };
}

/** Dashboard words for an update-lane state. */
export function updateStatusText(update) {
  if (!update || typeof update !== 'object') return '';
  const to = update.toRelease ? ` ke rilis ${update.toRelease}` : '';
  switch (update.state) {
    case 'checking': return 'memeriksa pembaruan connector…';
    case 'downloading': return `mengunduh pembaruan connector${to}…`;
    case 'restarting': return `pembaruan connector${to} terpasang; dimulai ulang otomatis`;
    case 'waiting_idle': return `pembaruan connector${to} menunggu pekerjaan selesai, lalu dimulai ulang otomatis`;
    case 'failed': return `pembaruan connector gagal${update.note ? ': ' + update.note : ''}; dicoba lagi otomatis`;
    case 'diverged': return 'versi connector berbeda dari server; perlu pemasangan ulang';
    case 'current': return 'connector versi terbaru';
    case 'off': return 'pembaruan otomatis tidak aktif (PC Windows: pasang ulang connector)';
    default: return '';
  }
}
