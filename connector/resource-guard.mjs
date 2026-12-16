import { readFile } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { statfs } from "node:fs/promises";

// Resource guard for the connector machine. It only stops NEW work from being
// claimed when the machine is close to unresponsive; work already running is
// never killed here. Defaults are conservative for a 4 GB VPS and every
// threshold can be tuned by environment variable.

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
// An env var that is present but empty (or only whitespace, or not a number)
// means "not tuned": the default applies. Number("") is 0, which used to
// clamp to the strictest threshold and hold the machine forever
// (review PR #59, Sedang 5).
const num = (value, fallback, min, max) => {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export function resourceGuardConfig(env = process.env) {
  return {
    enabled: String(env.ASKO_RESOURCE_GUARD ?? "").trim() !== "0",
    // Hold new work when less than 512 MiB is available, or RAM use reaches
    // 92%. On the 4 GB VPS that leaves room for SSH/dashboard to answer.
    ramAvailableMinBytes: num(env.ASKO_RAM_AVAILABLE_MIN_MB, 512, 64, 65536) * MiB,
    ramUsedMaxPercent: num(env.ASKO_RAM_USED_MAX_PERCENT, 92, 50, 99),
    // Swap thrashing was the visible failure on 2026-12-16 (99% swap, SSH
    // banner timeout). Hold well before that point.
    swapUsedMaxPercent: num(env.ASKO_SWAP_USED_MAX_PERCENT, 80, 10, 99),
    diskFreeMinBytes: num(env.ASKO_DISK_FREE_MIN_GB, 1, 0.1, 1024) * GiB,
    diskUsedMaxPercent: num(env.ASKO_DISK_USED_MAX_PERCENT, 95, 50, 99),
    // Production jobs are claimed one at a time by the worker; this is the
    // explicit ceiling reported to the dashboard and enforced by canClaim /
    // postAccounts through the busy state.
    maxActiveWindows: Math.trunc(num(env.ASKO_MAX_ACTIVE_WINDOWS, 1, 1, 20)),
  };
}

const pct = (used, total) => total > 0 ? Math.round((used / total) * 1000) / 10 : null;

/**
 * Pure threshold evaluation, unit-tested without touching the machine.
 * Missing readings (older platform, unreadable /proc) never hold work by
 * themselves: the guard only acts on evidence.
 *
 * Hysteresis: when the previous snapshot was held (`wasHeld`), a reading
 * must clear each threshold by a margin before work resumes, so a machine
 * hovering at the threshold does not flap between held and free every poll.
 */
export function evaluateResources(reading = {}, config = resourceGuardConfig({}), { wasHeld = false } = {}) {
  const ramTotal = Number(reading.ramTotalBytes) || 0;
  const ramAvailable = Number.isFinite(reading.ramAvailableBytes) ? Number(reading.ramAvailableBytes) : null;
  const ramUsed = ramTotal && ramAvailable !== null ? Math.max(0, ramTotal - ramAvailable) : null;
  const swapTotal = Number(reading.swapTotalBytes) || 0;
  const swapFree = Number.isFinite(reading.swapFreeBytes) ? Number(reading.swapFreeBytes) : null;
  const swapUsed = swapTotal && swapFree !== null ? Math.max(0, swapTotal - swapFree) : null;
  const diskTotal = Number(reading.diskTotalBytes) || 0;
  const diskFree = Number.isFinite(reading.diskFreeBytes) ? Number(reading.diskFreeBytes) : null;
  const diskUsed = diskTotal && diskFree !== null ? Math.max(0, diskTotal - diskFree) : null;
  const activeWindows = Number.isInteger(reading.activeWindows) ? reading.activeWindows : 0;
  const openWindows = Number.isInteger(reading.openWindows) ? reading.openWindows : 0;

  // Clear margins while held: 25% more free RAM/disk, 5 points less RAM/swap
  // use, 2 points less disk use than the hold threshold.
  const ramAvailableMin = wasHeld ? config.ramAvailableMinBytes * 1.25 : config.ramAvailableMinBytes;
  const ramUsedMax = wasHeld ? config.ramUsedMaxPercent - 5 : config.ramUsedMaxPercent;
  const swapUsedMax = wasHeld ? config.swapUsedMaxPercent - 5 : config.swapUsedMaxPercent;
  const diskFreeMin = wasHeld ? config.diskFreeMinBytes * 1.25 : config.diskFreeMinBytes;
  const diskUsedMax = wasHeld ? config.diskUsedMaxPercent - 2 : config.diskUsedMaxPercent;

  const reasons = [];
  if (config.enabled) {
    if (ramAvailable !== null && ramAvailable < ramAvailableMin)
      reasons.push({ code: "ram_available_low", label: `RAM tersedia tinggal ${Math.round(ramAvailable / MiB)} MB` });
    else if (ramUsed !== null && pct(ramUsed, ramTotal) >= ramUsedMax)
      reasons.push({ code: "ram_used_high", label: `RAM terpakai ${pct(ramUsed, ramTotal)}%` });
    if (swapUsed !== null && swapTotal >= 256 * MiB && pct(swapUsed, swapTotal) >= swapUsedMax)
      reasons.push({ code: "swap_used_high", label: `Swap terpakai ${pct(swapUsed, swapTotal)}%` });
    if (diskFree !== null && diskFree < diskFreeMin)
      reasons.push({ code: "disk_free_low", label: `Disk kosong tinggal ${(diskFree / GiB).toFixed(1).replace(".", ",")} GB` });
    else if (diskUsed !== null && pct(diskUsed, diskTotal) >= diskUsedMax)
      reasons.push({ code: "disk_used_high", label: `Disk terpakai ${pct(diskUsed, diskTotal)}%` });
    if (activeWindows > config.maxActiveWindows)
      reasons.push({ code: "active_windows_over_limit", label: `${activeWindows} jendela produksi aktif, batas ${config.maxActiveWindows}` });
  }

  return {
    enabled: config.enabled,
    held: reasons.length > 0,
    reasons,
    reason: reasons.length
      ? `Pekerjaan baru ditahan agar mesin tetap responsif: ${reasons.map(item => item.label).join("; ")}. Pekerjaan yang sedang jalan tidak dihentikan.`
      : null,
    ram: { totalBytes: ramTotal || null, availableBytes: ramAvailable, usedPercent: ramUsed === null ? null : pct(ramUsed, ramTotal) },
    swap: { totalBytes: swapTotal || null, freeBytes: swapFree, usedPercent: swapUsed === null ? null : pct(swapUsed, swapTotal) },
    disk: { totalBytes: diskTotal || null, freeBytes: diskFree, usedPercent: diskUsed === null ? null : pct(diskUsed, diskTotal) },
    openWindows,
    activeWindows,
    maxActiveWindows: config.maxActiveWindows,
    thresholds: {
      ramAvailableMinBytes: config.ramAvailableMinBytes,
      ramUsedMaxPercent: config.ramUsedMaxPercent,
      swapUsedMaxPercent: config.swapUsedMaxPercent,
      diskFreeMinBytes: config.diskFreeMinBytes,
      diskUsedMaxPercent: config.diskUsedMaxPercent,
    },
    checkedAt: reading.checkedAt ?? null,
  };
}

function parseMeminfo(text) {
  const values = {};
  for (const line of String(text ?? "").split("\n")) {
    const match = /^(\w+):\s+(\d+)\s+kB/.exec(line);
    if (match) values[match[1]] = Number(match[2]) * 1024;
  }
  return values;
}

/** Reads the machine once. Linux gets MemAvailable + swap from /proc. */
export async function readResources({ root, openWindows = 0, activeWindows = 0, env = process.env, wasHeld = false } = {}) {
  const meminfo = await readFile("/proc/meminfo", "utf8").then(parseMeminfo).catch(() => ({}));
  const disk = root ? await statfs(root).catch(() => null) : null;
  return evaluateResources({
    ramTotalBytes: meminfo.MemTotal ?? totalmem(),
    ramAvailableBytes: meminfo.MemAvailable ?? freemem(),
    swapTotalBytes: meminfo.SwapTotal ?? 0,
    swapFreeBytes: meminfo.SwapFree ?? null,
    diskTotalBytes: disk ? Number(disk.blocks) * Number(disk.bsize) : 0,
    diskFreeBytes: disk ? Number(disk.bavail) * Number(disk.bsize) : null,
    openWindows,
    activeWindows,
    checkedAt: new Date().toISOString(),
  }, resourceGuardConfig(env), { wasHeld });
}

// --- Snapshot freshness, cooldown, fail-safe (review PR #59, Sedang 5) ---

// The connector refreshes every 15 s; a snapshot older than this is stale
// evidence and must not keep (or release) a hold on its own.
export const RESOURCE_SNAPSHOT_MAX_AGE_MS = 60_000;
// Once held, stay held at least this long even if the next reading clears,
// so new work does not start into a machine that is still settling.
export const RESOURCE_HOLD_COOLDOWN_MS = 30_000;

const staleReason = missing => ({
  code: missing ? "resource_snapshot_missing" : "resource_snapshot_stale",
  label: missing
    ? "Kondisi mesin belum terbaca"
    : "Kondisi mesin terakhir sudah basi dan belum terbaca ulang",
});

/**
 * Stateful guard around the snapshots: expiry, cooldown, fail-safe.
 *
 * - No snapshot yet, or the last one is older than maxAgeMs (refresh keeps
 *   failing): held, with an explicit stale/missing reason. Fail-safe, not
 *   fail-open: new work waits until the machine can be read again. The
 *   escape hatch stays ASKO_RESOURCE_GUARD=0, whose snapshots report
 *   enabled:false and never hold.
 * - A held machine stays held for at least cooldownMs (plus the threshold
 *   hysteresis in evaluateResources, fed via wasHeldForHysteresis()).
 * - Work already running is never touched; this only gates new claims.
 */
export function createResourceGuard({
  maxAgeMs = RESOURCE_SNAPSHOT_MAX_AGE_MS,
  cooldownMs = RESOURCE_HOLD_COOLDOWN_MS,
  now = Date.now,
  // ASKO_RESOURCE_GUARD=0 at startup: never hold, not even fail-safe when a
  // refresh cannot be read at all.
  enabled = true,
} = {}) {
  let snapshot = null;
  let heldSince = null;
  let heldSnapshot = null;

  const staleView = () => {
    const missing = !snapshot;
    const reason = staleReason(missing);
    const base = snapshot ?? evaluateResources({}, resourceGuardConfig({}));
    if (!enabled) return { ...base, enabled: false, held: false, stale: true, reasons: [], reason: null };
    return {
      ...base,
      held: true,
      stale: true,
      reasons: [reason],
      reason: `Pekerjaan baru ditahan agar mesin tetap responsif: ${reason.label}. Pekerjaan yang sedang jalan tidak dihentikan.`,
    };
  };

  return {
    /** Stores a fresh evaluateResources() snapshot; returns what applies now. */
    update(next) {
      if (!next || typeof next !== "object") return this.current();
      snapshot = next;
      if (next.enabled === false || !next.held) {
        if (next.enabled === false) { heldSince = null; return snapshot; }
        // Cooldown: a clear reading inside the minimum hold keeps the hold,
        // with the original reasons, until the cooldown expires.
        if (heldSince !== null && now() - heldSince < cooldownMs && heldSnapshot) {
          snapshot = { ...next, held: true, cooldown: true,
            reasons: heldSnapshot.reasons, reason: heldSnapshot.reason };
          return snapshot;
        }
        heldSince = null;
        heldSnapshot = null;
        return snapshot;
      }
      if (heldSince === null) heldSince = now();
      heldSnapshot = next;
      return snapshot;
    },
    /** The snapshot that applies right now, expiring stale evidence. */
    current() {
      if (!snapshot) return staleView();
      if (snapshot.enabled === false) return snapshot;
      const checkedAt = Date.parse(snapshot.checkedAt ?? "");
      if (!Number.isFinite(checkedAt) || now() - checkedAt > maxAgeMs) return staleView();
      // Cooldown expiry is evaluated lazily too: a clear reading stored
      // during cooldown releases once the minimum hold has passed, even
      // before the next refresh lands.
      if (snapshot.cooldown && heldSince !== null && now() - heldSince >= cooldownMs) {
        heldSince = null;
        heldSnapshot = null;
        snapshot = { ...snapshot, held: false, cooldown: false, reasons: [], reason: null };
      }
      return snapshot;
    },
    held() {
      return this.current().held === true;
    },
    /**
     * Whether the next reading must clear the hysteresis margins. Only a
     * real resource hold counts — a stale/missing fail-safe hold must not
     * make the first healthy reading clear a stricter bar.
     */
    wasHeldForHysteresis() {
      return !!snapshot && snapshot.enabled !== false && snapshot.held === true && !snapshot.stale;
    },
  };
}
