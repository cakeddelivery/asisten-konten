// Chrome watchdog: a used Flow/TikTok window that dies (OOM/swap thrash on
// a small VPS, X server/Xvfb gone, connector self-update restart killing
// the cgroup, a stale Singleton lock) must come back by itself. Before
// this, a profile that flipped to DISCONNECTED was excluded from the
// maintenance chrome check (unless ASKO_OPEN_PROFILES_ON_START=1), the
// 15s inspect cycle only re-marked it DISCONNECTED, and the owner had to
// press "Buka Chrome/Flow" by hand — "kok sering mati gini ya".
//
// Pure decisions live here so they are unit-tested; connector.mjs owns
// the probing, opening, and persistence. Profile/session data is never
// touched: reopening only starts Chrome on the same user-data-dir.

export const WATCHDOG_BACKOFF_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000];

/** Delay before the next automatic reopen after `attempts` failures. */
export function watchdogBackoffMs(attempts) {
  const n = Number.isInteger(attempts) && attempts > 0 ? attempts : 0;
  return WATCHDOG_BACKOFF_MS[Math.min(n, WATCHDOG_BACKOFF_MS.length - 1)];
}

/**
 * A profile that has actually been used (accounts read, a TikTok sign-in,
 * seen alive, or closed by the resource guard). A brand-new profile that
 * was never opened is NOT auto-opened: nobody has signed in there yet.
 */
export function profileWasUsed(profile) {
  if (!profile || typeof profile.cdpPort !== "number") return false;
  return profile.guardClosed === true
    || (Array.isArray(profile.accounts) && profile.accounts.length > 0)
    || !!profile.account
    || !!profile.tiktok?.username
    || !!profile.lastSeen
    || (profile.status && profile.status !== "DISCONNECTED");
}

/**
 * The next dead window to reopen automatically, or undefined. One at a
 * time; never while the machine is resource-held or producing (render /
 * post / maintenance), so recovery never disturbs work in flight — the
 * retry simply lands after it. `answering` holds the profile ids whose
 * Chrome debugging port answered the probe just now.
 */
export function nextWatchdogReopen(profiles, {
  now = Date.now(), held = false, busy = false, answering = new Set(),
} = {}) {
  if (held || busy) return undefined;
  return (Array.isArray(profiles) ? profiles : []).find(profile =>
    profileWasUsed(profile)
    && !answering.has(profile.id)
    && !(Number(profile.chromeReopenNextAt) > now));
}

/** Why Chrome died / would not start, as a known code (never raw text). */
export function classifyChromeDeath(text) {
  const value = String(text ?? "");
  if (/cannot open display|missing x server|no display|ozone_platform_x11|failed to connect to the bus/i.test(value))
    return "display_unavailable";
  if (/profile.*(in use|locked)|singleton/i.test(value)) return "profile_locked";
  if (/sandbox|zygote|namespace/i.test(value)) return "sandbox_blocked";
  if (/out of memory|oom|killed|sigkill|signal 9/i.test(value)) return "chrome_killed";
  if (/chrome_not_found/i.test(value)) return "chrome_not_found";
  if (/resource_held/i.test(value)) return "resource_held";
  if (/chrome_exited/i.test(value)) return "chrome_exited";
  if (/chrome_not_started/i.test(value)) return "chrome_not_started";
  return "chrome_unreachable";
}

const DEATH_NOTES = {
  display_unavailable: "layar virtual (Xvfb/X server) di mesin connector tidak tersedia",
  profile_locked: "profil Chrome terkunci proses lama (Singleton)",
  sandbox_blocked: "sandbox Chrome diblokir sistem di mesin connector",
  chrome_killed: "Chrome dimatikan sistem (kemungkinan RAM/swap habis)",
  chrome_exited: "proses Chrome berhenti sendiri",
  chrome_not_started: "Chrome gagal mulai",
  chrome_not_found: "Chrome tidak ditemukan di mesin connector",
  resource_held: "mesin ditahan penjaga sumber daya (RAM/swap/disk)",
  chrome_unreachable: "Chrome tidak menjawab di port kendalinya",
};

/** Human note for a death code, shown in the dashboard. */
export function chromeDeathNote(code) {
  return DEATH_NOTES[code] ?? DEATH_NOTES.chrome_unreachable;
}
