// Automatic Flow account/balance scan cadence (2026-12-18, owner order:
// "pindai akun Flow dilakukan setiap 5 menit di semua connector").
//
// Every active connector runs its own scan on this cadence. The scan is
// still subordinate to production and to the resource guard: a render, a
// post, the owner's screen, a maintenance run, or a resource hold defers
// the scan (with the reason reported) and it is retried shortly after,
// instead of being silently dropped for a whole interval — the old code
// stamped lastScan before checking whether the scan could run, and used
// profile.scannedAt (refreshed by every active-balance read) as the
// persisted scan time, so a busy dashboard could postpone the full scan
// forever and balances sat 40 minutes stale.

export const FLOW_SCAN_EVERY_MS = 300_000;
export const FLOW_SCAN_RETRY_MS = 30_000;
// A balance read inside this window is fresh; older than this the next
// scan must actually re-read it (never re-stamp a remembered figure).
export const FLOW_BALANCE_FRESH_MS = 300_000;
// Machines offset their scans by up to a minute (hostname hash) so the
// Desktop and the VPS do not scan in the same second; the offset is part
// of the cadence, so each connector still scans every ~5 minutes.
export const FLOW_SCAN_STAGGER_MAX_MS = 60_000;

const clampEvery = value => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return FLOW_SCAN_EVERY_MS;
  // An env override may scan more often, never less often than the
  // owner's 5-minute order.
  return Math.min(FLOW_SCAN_EVERY_MS, Math.max(60_000, Math.trunc(parsed)));
};

/** Scan interval for this connector; ASKO_CONNECTOR_RESCAN_MS may only shorten it. */
export function flowScanEveryMs(env = process.env) {
  return clampEvery(env?.ASKO_CONNECTOR_RESCAN_MS);
}

export function flowScanStaggerMs(machineName) {
  const text = String(machineName ?? "");
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return text ? hash % FLOW_SCAN_STAGGER_MAX_MS : 0;
}

/**
 * What the auto-scan should do now. Pure, so the cadence/guards are
 * unit-tested without Chrome.
 *
 * action:
 *  - "scan":        full account scan (discover + balances)
 *  - "active-only": swap-only resource hold — refresh only the active
 *                   account's balance; a full scan is the load that keeps
 *                   swap pinned, so the rest waits for the guard to clear
 *  - "wait":        deferred; `reason` says why, `retryMs` when to re-ask
 *  - "idle":        not due yet; `nextAt` is when it becomes due
 *
 * `lastScanAt` is when the last scan actually STARTED (persisted per
 * profile), never a balance-read time.
 */
export function flowScanDecision({
  now = Date.now(), lastScanAt = 0, everyMs = FLOW_SCAN_EVERY_MS, staggerMs = 0,
  held = false, swapOnlyHeld = false,
  rendering = false, posting = false, controlling = false,
  maintenanceBusy = false, scanning = false,
} = {}) {
  const interval = clampEvery(everyMs);
  const stagger = Math.min(FLOW_SCAN_STAGGER_MAX_MS, Math.max(0, Number(staggerMs) || 0));
  const last = Number(lastScanAt) > 0 ? Number(lastScanAt) : 0;
  const nextAt = last ? last + interval + stagger : now;
  const wait = reason => ({ action: "wait", due: true, reason, retryMs: FLOW_SCAN_RETRY_MS, nextAt: now + FLOW_SCAN_RETRY_MS, everyMs: interval });
  if (scanning) return wait("scanning");
  if (rendering) return wait("rendering");
  if (posting) return wait("posting");
  if (controlling) return wait("controlling");
  if (maintenanceBusy) return wait("maintenance");
  if (held && !swapOnlyHeld) return wait("resource_held");
  if (last && now < nextAt)
    return { action: "idle", due: false, reason: null, retryMs: Math.max(1_000, nextAt - now), nextAt, everyMs: interval };
  if (held && swapOnlyHeld)
    return { action: "active-only", due: true, reason: "swap_only_held", retryMs: FLOW_SCAN_RETRY_MS, nextAt, everyMs: interval };
  return { action: "scan", due: true, reason: null, retryMs: interval, nextAt, everyMs: interval };
}

/** Oldest balance read among accounts, or null when none was ever read. */
export function oldestBalanceReadAt(accounts) {
  const reads = (Array.isArray(accounts) ? accounts : [])
    .map(item => Date.parse(item?.creditsReadAt ?? ""))
    .filter(Number.isFinite);
  return reads.length ? Math.min(...reads) : null;
}

// RAM-aware rotating scan (owner order 2026-12-19: scanning must not be
// too fast, the profile is clicked first so the credit is realtime, and
// not every account is scanned every 5 minutes on a 4 GB VPS).
//
// Why: each account read navigates the one Flow tab to that account's
// address, which reloads the whole Flow app in Chrome; opening a project
// to find the balance loads it again. Ten-plus accounts back to back
// every 5 minutes kept a 4 GB VPS in swap almost continuously, which is
// exactly what starved renders. So the 5-minute tick now refreshes the
// ACTIVE account (profile click, realtime) plus a small rotating batch
// of the stalest other accounts, paced, one tab, sequentially. A full
// discovery scan (every number, new accounts) is manual / first-run /
// after the owner used the window — never the 5-minute tick.
export function scanBatchSize(totalMemBytes) {
  const gb = Number(totalMemBytes) / 1024 ** 3;
  if (!Number.isFinite(gb) || gb <= 0) return 2;
  if (gb <= 4.5) return 2;   // VPS 4 GB: active + 2 rotating per 5 min
  if (gb <= 8.5) return 4;
  return 8;
}
// Pause between accounts so Chrome can release the previous Flow app
// instance instead of stacking reloads; slower on small RAM.
export function scanPaceMs(totalMemBytes) {
  const gb = Number(totalMemBytes) / 1024 ** 3;
  return Number.isFinite(gb) && gb > 8.5 ? 1500 : 3000;
}
/** The authUsers to re-read this tick: known accounts, stalest balance
 * first (never-read first), active account excluded (it is read anyway),
 * capped at the RAM batch size. */
export function scanBatch(accounts, { batchSize = 2, activeAccount = null } = {}) {
  const rows = (Array.isArray(accounts) ? accounts : [])
    .filter(account => account && Number.isInteger(account.authUser) && account.account
      && String(account.account).toLowerCase() !== String(activeAccount ?? '').toLowerCase());
  // Audit 20 Des: order by last ATTEMPT, not last successful read, or two
  // permanently unreadable accounts head-of-line block the whole rotation.
  const attempted = a => Date.parse(a.scanAttemptedAt ?? a.scannedAt ?? a.creditsReadAt ?? '') || 0;
  rows.sort((a, b) => attempted(a) - attempted(b));
  return rows.slice(0, Math.max(0, batchSize)).map(account => account.authUser);
}
