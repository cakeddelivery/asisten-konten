import { readFile, statfs } from "node:fs/promises";
import { execFile } from "node:child_process";
import { freemem, totalmem } from "node:os";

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
const OFF_WORDS = new Set(["0", "false", "off", "no"]);
const envWord = value => String(value ?? "").trim().toLowerCase();
// A threshold env var: blank/garbage means "not tuned" (the default), while
// 0 / false / off / no (or any non-positive number) DISABLES that one check
// instead of clamping to the strictest possible threshold, which held the
// machine forever (review PR #59, Tinggi 7). `disabled` is the sentinel the
// evaluator can never trip: 0 for "at least this much free" checks, a
// percent above 100 for "at most this percent used" checks.
const num = (value, fallback, min, max, disabled) => {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  if (OFF_WORDS.has(envWord(value))) return disabled;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed <= 0) return disabled;
  return Math.min(max, Math.max(min, parsed));
};

/** @param {Record<string, string | undefined>} [env] */
export function resourceGuardConfig(env = process.env) {
  return {
    // ASKO_RESOURCE_GUARD=0/false/off/no turns the guard off entirely (the
    // operator escape hatch); blank or unrecognised values keep it on.
    enabled: !OFF_WORDS.has(envWord(env.ASKO_RESOURCE_GUARD)),
    // Hold new work when less than 512 MiB is available, or RAM use reaches
    // 92%. On the 4 GB VPS that leaves room for SSH/dashboard to answer.
    ramAvailableMinBytes: num(env.ASKO_RAM_AVAILABLE_MIN_MB, 512, 64, 65536, 0) * MiB,
    ramUsedMaxPercent: num(env.ASKO_RAM_USED_MAX_PERCENT, 92, 50, 99, 101),
    // Swap thrashing was the visible failure on 2026-12-16 (99% swap, SSH
    // banner timeout). Hold before that point, but not at 80%: the account
    // scan itself loads Chrome through every account and pushed the 1,9 GB
    // swap to 80,5% on 2026-12-17 while RAM was still available, so the
    // guard then held the render AND the balance refresh that would have
    // cleared the wait (scan/render mutual lock). 90% still holds well
    // before thrashing; RAM thresholds guard the rest.
    swapUsedMaxPercent: num(env.ASKO_SWAP_USED_MAX_PERCENT, 90, 10, 99, 101),
    diskFreeMinBytes: num(env.ASKO_DISK_FREE_MIN_GB, 1, 0.1, 1024, 0) * GiB,
    diskUsedMaxPercent: num(env.ASKO_DISK_USED_MAX_PERCENT, 95, 50, 99, 101),
    // Production jobs are claimed one at a time by the worker; this is the
    // explicit ceiling reported to the dashboard and enforced by canClaim /
    // postAccounts through the busy state.
    maxActiveWindows: Math.trunc(num(env.ASKO_MAX_ACTIVE_WINDOWS, 1, 1, 20, 1000)),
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
  const ramUsedMax = config.ramUsedMaxPercent > 100 ? config.ramUsedMaxPercent
    : wasHeld ? config.ramUsedMaxPercent - 5 : config.ramUsedMaxPercent;
  // Swap hysteresis is only 2 points: swapped-out idle Chrome pages stay in
  // swap until touched, so demanding a 5-point drop (<85% from a 90% hold)
  // held the VPS forever at 92% swap with RAM half free (2026-12-18).
  const swapUsedMax = config.swapUsedMaxPercent > 100 ? config.swapUsedMaxPercent
    : wasHeld ? config.swapUsedMaxPercent - 2 : config.swapUsedMaxPercent;
  const diskFreeMin = wasHeld ? config.diskFreeMinBytes * 1.25 : config.diskFreeMinBytes;
  const diskUsedMax = config.diskUsedMaxPercent > 100 ? config.diskUsedMaxPercent
    : wasHeld ? config.diskUsedMaxPercent - 2 : config.diskUsedMaxPercent;

  const reasons = [];
  if (config.enabled) {
    if (ramAvailable !== null && ramAvailable < ramAvailableMin)
      reasons.push({ code: "ram_available_low", label: `RAM tersedia tinggal ${Math.round(ramAvailable / MiB)} MB` });
    else if (ramUsed !== null && pct(ramUsed, ramTotal) >= ramUsedMax)
      reasons.push({ code: "ram_used_high", label: `RAM terpakai ${pct(ramUsed, ramTotal)}%` });
    // Swap occupancy alone is not thrashing: Linux keeps idle pages swapped
    // out long after pressure ends (VPS 2026-12-18: swap 92%, RAM 50% used,
    // yet every claim/post was held and nothing could loosen it). Swap only
    // holds with corroborating RAM pressure (available RAM near the floor),
    // an unreadable RAM figure (fail-safe), or near-total swap (>=98%).
    const swapPct = swapUsed !== null ? pct(swapUsed, swapTotal) : null;
    const ramPressure = ramAvailable === null || ramAvailable < config.ramAvailableMinBytes * 1.25;
    if (swapPct !== null && swapTotal >= 256 * MiB && swapPct >= swapUsedMax && (ramPressure || swapPct >= 98))
      reasons.push({ code: "swap_used_high", label: `Swap terpakai ${swapPct}%` });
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
    // Chrome windows open but not producing: the load the connector may shed
    // (close) while held, keeping the active window(s) untouched.
    idleWindows: Math.max(0, openWindows - activeWindows),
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

/**
 * Windows pagefile (the swap equivalent) from Win32_PageFileUsage JSON:
 * one object or an array, AllocatedBaseSize/CurrentUsage in MiB. Node's os
 * module exposes no swap figure, so this is read through PowerShell CIM.
 * Returns null when the shape is not recognisable: an unreadable pagefile
 * never holds work by itself, the RAM thresholds still apply.
 */
export function parseWindowsPageFileUsage(text) {
  let parsed;
  try { parsed = JSON.parse(String(text ?? "")); } catch { return null; }
  const rows = (Array.isArray(parsed) ? parsed : [parsed])
    .filter(row => row && Number.isFinite(Number(row.AllocatedBaseSize)));
  if (!rows.length) return null;
  const totalMiB = rows.reduce((sum, row) => sum + Math.max(0, Number(row.AllocatedBaseSize)), 0);
  const usedMiB = rows.reduce((sum, row) => sum + Math.max(0, Number(row.CurrentUsage) || 0), 0);
  return {
    swapTotalBytes: totalMiB * MiB,
    swapFreeBytes: Math.max(0, totalMiB - usedMiB) * MiB,
  };
}

const PAGEFILE_COMMAND =
  "Get-CimInstance Win32_PageFileUsage | Select-Object AllocatedBaseSize,CurrentUsage | ConvertTo-Json -Compress";
// PowerShell startup is itself load, so the pagefile figure is cached: swap
// pressure moves slowly next to the 15 s RAM refresh.
export const WINDOWS_PAGEFILE_TTL_MS = 5 * 60_000;
let pageFileCache = { at: 0, value: null };

async function readWindowsSwap({ execFileImpl, now, pageFileTtlMs }) {
  if (!execFileImpl && now() - pageFileCache.at < pageFileTtlMs) return pageFileCache.value;
  const value = await new Promise(resolve => {
    try {
      (execFileImpl ?? execFile)("powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", PAGEFILE_COMMAND],
        { timeout: 10_000, windowsHide: true },
        (error, stdout) => resolve(error ? null : parseWindowsPageFileUsage(stdout)));
    } catch { resolve(null); }
  });
  if (!execFileImpl) pageFileCache = { at: now(), value };
  return value;
}

/**
 * Reads the machine once.
 * - Linux: MemAvailable + swap from /proc/meminfo.
 * - Windows: os.freemem() is the available physical memory
 *   (GlobalMemoryStatusEx ullAvailPhys via libuv), and swap is the pagefile
 *   usage above; when PowerShell/CIM cannot answer, swap is reported as
 *   unknown (null) and only the RAM/disk thresholds can hold work.
 * - Other platforms: os totals/free, swap unknown.
 * `platform`, `execFileImpl`, `meminfoText`, `now` are injectable for tests.
 * @param {{ root?: string, openWindows?: number, activeWindows?: number,
 *   env?: Record<string, string | undefined>, wasHeld?: boolean, platform?: string,
 *   execFileImpl?: Function, meminfoText?: string, now?: () => number,
 *   pageFileTtlMs?: number }} [options]
 */
export async function readResources({
  root = undefined, openWindows = 0, activeWindows = 0, env = process.env, wasHeld = false,
  platform = process.platform, execFileImpl = undefined, meminfoText = undefined, now = Date.now,
  pageFileTtlMs = WINDOWS_PAGEFILE_TTL_MS,
} = {}) {
  const meminfo = platform === "linux"
    ? parseMeminfo(meminfoText ?? await readFile("/proc/meminfo", "utf8").catch(() => ""))
    : {};
  const swap = platform === "win32"
    ? await readWindowsSwap({ execFileImpl, now, pageFileTtlMs })
    : null;
  const disk = root ? await statfs(root).catch(() => null) : null;
  return evaluateResources({
    ramTotalBytes: meminfo.MemTotal ?? totalmem(),
    ramAvailableBytes: meminfo.MemAvailable ?? freemem(),
    swapTotalBytes: meminfo.SwapTotal ?? swap?.swapTotalBytes ?? 0,
    swapFreeBytes: meminfo.SwapFree ?? swap?.swapFreeBytes ?? null,
    diskTotalBytes: disk ? Number(disk.blocks) * Number(disk.bsize) : 0,
    diskFreeBytes: disk ? Number(disk.bavail) * Number(disk.bsize) : null,
    openWindows,
    activeWindows,
    checkedAt: new Date(now()).toISOString(),
  }, resourceGuardConfig(env), { wasHeld });
}

// --- Snapshot freshness, cooldown, fail-safe (review PR #59, Tinggi 7) ---

// The connector refreshes every 15 s; a snapshot older than this is stale
// evidence and must not keep (or release) a hold on its own.
export const RESOURCE_SNAPSHOT_MAX_AGE_MS = 60_000;
// Once a clear reading arrives, stay held this long on clear readings before
// resuming, so new work does not start into a machine still settling. The
// clock runs from the first CLEAR reading, not from when the hold began:
// a long hold followed by one borderline-clear reading must not release
// instantly just because the hold itself is old.
export const RESOURCE_HOLD_COOLDOWN_MS = 30_000;
// A checkedAt further than this into the future is not clock skew, it is a
// broken/future-dated snapshot: stale evidence, never a fresh release.
export const RESOURCE_SNAPSHOT_FUTURE_SKEW_MS = 5_000;

const staleReason = missing => ({
  code: missing ? "resource_snapshot_missing" : "resource_snapshot_stale",
  label: missing
    ? "Kondisi mesin belum terbaca"
    : "Kondisi mesin terakhir sudah basi dan belum terbaca ulang",
});

/**
 * Stateful guard around the snapshots: expiry, cooldown, fail-safe.
 *
 * - No snapshot yet, the last one older than maxAgeMs, dated in the future,
 *   or a refresh that failed (update(null) / fail()): held, with an explicit
 *   stale/missing reason. Fail-safe, not fail-open: an invalid update never
 *   hands back the previous snapshot as not-held. The escape hatch stays
 *   ASKO_RESOURCE_GUARD=0/false, whose snapshots report enabled:false and
 *   never hold.
 * - Snapshots are monotonic: an older reading arriving after a newer one is
 *   ignored, so a delayed clear snapshot cannot release a newer hold.
 * - A held machine releases only after cooldownMs of clear readings (plus
 *   the threshold hysteresis in evaluateResources, fed via
 *   wasHeldForHysteresis()).
 * - Work already running is never touched; this only gates new work.
 */
export function createResourceGuard({
  maxAgeMs = RESOURCE_SNAPSHOT_MAX_AGE_MS,
  cooldownMs = RESOURCE_HOLD_COOLDOWN_MS,
  futureSkewMs = RESOURCE_SNAPSHOT_FUTURE_SKEW_MS,
  now = Date.now,
  // ASKO_RESOURCE_GUARD=0/false at startup: never hold, not even fail-safe
  // when a refresh cannot be read at all.
  enabled = true,
} = {}) {
  let snapshot = null;      // last accepted snapshot (may be a cooldown view)
  let heldSnapshot = null;  // last genuinely held reading, for its reasons
  let clearSince = null;    // first clear reading after a hold
  let invalidated = false;  // a refresh failed since the last good reading

  const checkedMs = snap => Date.parse(snap?.checkedAt ?? "");
  const isFresh = snap => {
    const at = checkedMs(snap);
    return Number.isFinite(at) && now() - at <= maxAgeMs && at - now() <= futureSkewMs;
  };

  const staleView = () => {
    const missing = !snapshot;
    const reason = staleReason(missing);
    const base = snapshot ?? evaluateResources({}, resourceGuardConfig({}));
    if (!enabled || base.enabled === false)
      return { ...base, enabled: false, held: false, stale: true, reasons: [], reason: null };
    return {
      ...base,
      held: true,
      stale: true,
      reasons: [reason],
      reason: `Pekerjaan baru ditahan agar mesin tetap responsif: ${reason.label}. Pekerjaan yang sedang jalan tidak dihentikan.`,
    };
  };

  const guard = {
    /**
     * Stores a fresh evaluateResources() snapshot; returns what applies now.
     * update(null) (or any non-object, stale-dated or future-dated reading)
     * is a failed refresh: the previous snapshot is invalidated and the
     * fail-safe stale hold applies instead of the old not-held view.
     */
    update(next) {
      if (!next || typeof next !== "object" || (next.enabled !== false && !isFresh(next))) {
        invalidated = true;
        return guard.current();
      }
      // Monotonic: ignore a reading older than the one already applied.
      if (snapshot && Number.isFinite(checkedMs(snapshot)) && checkedMs(next) < checkedMs(snapshot))
        return guard.current();
      invalidated = false;
      if (next.enabled === false) {
        snapshot = next;
        heldSnapshot = null;
        clearSince = null;
        return snapshot;
      }
      if (next.held) {
        snapshot = next;
        heldSnapshot = next;
        clearSince = null;
        return snapshot;
      }
      // Clear reading. After a hold it must stay clear for the cooldown,
      // counted from this first clear reading.
      if (heldSnapshot) {
        if (clearSince === null) clearSince = now();
        if (now() - clearSince < cooldownMs) {
          snapshot = { ...next, held: true, cooldown: true,
            reasons: heldSnapshot.reasons, reason: heldSnapshot.reason };
          return snapshot;
        }
        heldSnapshot = null;
        clearSince = null;
      }
      snapshot = next;
      return snapshot;
    },
    /** A refresh attempt failed or timed out: fail-safe until one succeeds. */
    fail() {
      invalidated = true;
      return guard.current();
    },
    /** The snapshot that applies right now, expiring stale evidence. */
    current() {
      if (!enabled) return staleView();
      if (!snapshot || invalidated) return staleView();
      if (snapshot.enabled === false) return snapshot;
      if (!isFresh(snapshot)) return staleView();
      // Cooldown expiry is evaluated lazily too: clear readings stored
      // during cooldown release once they have stayed clear long enough,
      // even before the next refresh lands.
      if (snapshot.cooldown && clearSince !== null && now() - clearSince >= cooldownMs) {
        heldSnapshot = null;
        clearSince = null;
        snapshot = { ...snapshot, held: false, cooldown: false, reasons: [], reason: null };
      }
      return snapshot;
    },
    held() {
      return guard.current().held === true;
    },
    /**
     * Whether the next reading must clear the hysteresis margins. Only a
     * fresh, real resource hold counts — a stale/missing fail-safe hold must
     * not make the first healthy reading clear a stricter bar.
     */
    wasHeldForHysteresis() {
      return !!snapshot && !invalidated && snapshot.enabled !== false
        && snapshot.held === true && !snapshot.stale && isFresh(snapshot);
    },
  };
  return guard;
}
