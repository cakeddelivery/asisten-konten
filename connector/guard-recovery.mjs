// Resource-guard window recovery (review PR #59 audit ulang, Tinggi 3).
//
// While held for RAM/swap the connector closes idle Chrome windows beyond
// the active-window ceiling to shed load. Those windows must come back by
// themselves once the machine recovers — a closed window that only a
// manual open or a connector restart revives silently drops its accounts
// from the pool/status. The connector marks every window it closes with
// `guardClosed` on the profile (persisted in profiles.json, so a restart
// during the hold keeps the debt), and this module decides, purely:
//   - which answering windows close (keep the ones holding a TikTok
//     sign-in / the most detected accounts first), and
//   - which guard-closed window reopens next once the hold clears
//     (one at a time, spaced, with a retry cooldown after a failure).
// Self-update is also decided here: held must not block the very update
// that could fix the guard, so a bounded, cooled-down update check may
// run while held — except when the hold is about disk space, where a
// download would make things worse.

export const GUARD_REOPEN_SPACING_MS = 20_000;
export const GUARD_REOPEN_RETRY_MS = 5 * 60_000;
// 15 minutes, not 6 hours: the version check is one cheap GET and the
// download only happens for a newer release. A 6-hour cooldown burned by a
// check that ran BEFORE a deploy left a held VPS on the old connector for
// hours after the fix shipped (2026-12-18, 1803 vs 1804).
export const HELD_UPDATE_COOLDOWN_MS = 15 * 60_000;

/**
 * Which answering windows to close while held: keep `maxActiveWindows`
 * (at least one), preferring windows with a TikTok sign-in, then the
 * most detected Flow accounts, then profile order. Returns the profiles
 * to close (possibly empty).
 */
export function planIdleWindowClose(answering, maxActiveWindows) {
  const list = Array.isArray(answering) ? answering : [];
  const keep = Math.max(1, Math.min(
    Number.isInteger(maxActiveWindows) && maxActiveWindows > 0 ? maxActiveWindows : 1,
    list.length));
  const ranked = list.map((profile, index) => ({ profile, index })).sort((a, b) =>
    Number(!!b.profile.tiktok?.username) - Number(!!a.profile.tiktok?.username) ||
    (b.profile.accounts?.length ?? 0) - (a.profile.accounts?.length ?? 0) ||
    a.index - b.index);
  const kept = new Set(ranked.slice(0, keep).map(item => item.profile));
  return list.filter(profile => !kept.has(profile));
}

/**
 * The next guard-closed window to reopen, or undefined: only while not
 * held, nothing producing/controlling, the spacing since the last reopen
 * has passed, and the profile's own retry cooldown (after a failed open)
 * has passed. One window per call; the caller re-asks on its timer.
 */
export function nextGuardReopen(profiles, {
  held = false, busy = false, now = Date.now(),
  lastReopenAt = 0, spacingMs = GUARD_REOPEN_SPACING_MS,
  retryMs = GUARD_REOPEN_RETRY_MS,
} = {}) {
  if (held || busy) return undefined;
  if (now - lastReopenAt < spacingMs) return undefined;
  return (Array.isArray(profiles) ? profiles : []).find(profile =>
    profile.guardClosed === true &&
    typeof profile.cdpPort === "number" &&
    !(profile.guardReopenFailedAt > now - retryMs));
}

/**
 * Which maintenance checks may run. Not held: everything. Held: disk
 * cleanup always (it helps recovery), plus the self-update check when
 * its cooldown has passed and the hold is not about disk space — a
 * machine held by a guard bug must still be able to receive the fix,
 * but not by downloading into a full disk or hammering the bundle
 * endpoint every maintenance cycle.
 */
/** @param {{held?: boolean, reasons?: {code?: string}[],
 *   lastHeldUpdateAt?: number, now?: number, updateCooldownMs?: number}} [input] */
export function maintenanceOnlyWhileHeld({ held = false, reasons = [],
  lastHeldUpdateAt = 0, now = Date.now(),
  updateCooldownMs = HELD_UPDATE_COOLDOWN_MS } = {}) {
  if (!held) return undefined; // run everything
  const diskHeld = (Array.isArray(reasons) ? reasons : [])
    .some(item => /^disk_/.test(String(item?.code ?? "")));
  const updateDue = !diskHeld && now - lastHeldUpdateAt >= updateCooldownMs;
  return updateDue ? ["disk", "update"] : ["disk"];
}
