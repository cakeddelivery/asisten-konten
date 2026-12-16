import { readFile } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { statfs } from "node:fs/promises";

// Resource guard for the connector machine. It only stops NEW work from being
// claimed when the machine is close to unresponsive; work already running is
// never killed here. Defaults are conservative for a 4 GB VPS and every
// threshold can be tuned by environment variable.

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const num = (value, fallback, min, max) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export function resourceGuardConfig(env = process.env) {
  return {
    enabled: env.ASKO_RESOURCE_GUARD !== "0",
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
 */
export function evaluateResources(reading = {}, config = resourceGuardConfig({})) {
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

  const reasons = [];
  if (config.enabled) {
    if (ramAvailable !== null && ramAvailable < config.ramAvailableMinBytes)
      reasons.push({ code: "ram_available_low", label: `RAM tersedia tinggal ${Math.round(ramAvailable / MiB)} MB` });
    else if (ramUsed !== null && pct(ramUsed, ramTotal) >= config.ramUsedMaxPercent)
      reasons.push({ code: "ram_used_high", label: `RAM terpakai ${pct(ramUsed, ramTotal)}%` });
    if (swapUsed !== null && swapTotal >= 256 * MiB && pct(swapUsed, swapTotal) >= config.swapUsedMaxPercent)
      reasons.push({ code: "swap_used_high", label: `Swap terpakai ${pct(swapUsed, swapTotal)}%` });
    if (diskFree !== null && diskFree < config.diskFreeMinBytes)
      reasons.push({ code: "disk_free_low", label: `Disk kosong tinggal ${(diskFree / GiB).toFixed(1).replace(".", ",")} GB` });
    else if (diskUsed !== null && pct(diskUsed, diskTotal) >= config.diskUsedMaxPercent)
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
export async function readResources({ root, openWindows = 0, activeWindows = 0, env = process.env } = {}) {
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
  }, resourceGuardConfig(env));
}
