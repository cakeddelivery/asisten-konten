// Chooses the Flow account a job is rendered on. Candidates come from the balances the connector remembers, and
// those can be minutes old: a render that just finished, or one started by hand in the same window, has spent
// credits since. So the account the window was moved onto is read again, live, before it is trusted with a job.
//
//   candidates: [{ profile, account, authUser, credits }], richest first, each claimed to afford `credits`
//   use(candidate)      -> moves the window onto that account; false when it cannot be reached
//   readLive(candidate) -> { account, credits } as the Flow page shows it now, or undefined when unreadable
//   remember(candidate, credits) -> stores a freshly read balance

/**
 * One candidate, with the reason it was or was not chosen. The slot rules
 * (review PR #59, Tinggi 3) need the reason: a fallback account may only be
 * used when the active account's LIVE balance is proven insufficient, never
 * because the active account was unreachable, showed another account, or its
 * balance could not be read.
 *
 * status:
 *   'chosen'       live balance read and enough
 *   'insufficient' live balance read and below `credits` (the only status
 *                  that may unlock a fallback)
 *   'unreadable'   window moved, but the live balance could not be read;
 *                  `candidate.credits` is the remembered figure, if any
 *   'wrong_account' the window shows another account than the one asked for
 *   'unusable'     the window could not be moved onto the account at all
 *                  (signed out, age gate, Chrome gone, ...)
 */
// --- Revoked / excluded accounts (review PR #59, Tinggi 2) ---
//
// Revoking a slot must also stop the legacy (flag-off) pool from picking the
// account again just because its Chrome window still holds it and its balance
// is the richest. The server is the authority: it sends the authoritative
// exclusion list on claim/report answers (job or empty) as
// `excludedAccounts` (preferred) or `revokedAccountRefs`, a full list every
// time (an empty list means "nothing is excluded any more", e.g. after a
// deliberate re-bind). Entries are hash tombstones { platform, tombstone }
// (the server never sends the revoked account itself; a TikTok entry also
// carries businessProfileIds, because its hash mixes the profile in).
// Bare strings / { platform, accountRef } from older servers still parse.
// A payload without any exclusion field returns null ("no news", keep the
// previous list) as opposed to an empty set ("authoritatively none").

const EXCLUSION_FIELDS = ["excludedAccounts", "revokedAccountRefs", "revokedAccounts",
  "tombstonedAccountRefs", "accountExclusions"];
const refKey = (platform, ref) => {
  const clean = String(ref ?? "").trim().toLowerCase().replace(/^@/, "");
  if (!clean) return null;
  const plat = String(platform ?? "").trim().toLowerCase();
  return plat === "flow" || plat === "tiktok" ? `${plat}:${clean}` : clean;
};

// The server's tombstone hash, byte for byte (src/lib/account-slots.ts
// hashIdentity/revokedAccountTombstone): two FNV-1a passes over the
// identity string. Flow keys on the account only; TikTok on profile+account.
function hashIdentity(input) {
  const hash = seed => {
    let value = seed >>> 0;
    for (let i = 0; i < input.length; i++) {
      value ^= input.charCodeAt(i);
      value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value.toString(16).padStart(8, "0");
  };
  return `${hash(0x811c9dc5)}${hash(0x1000193)}`;
}
export function revokedAccountTombstone(platform, businessProfileId, accountRef) {
  const identity = platform === "flow"
    ? `flow:${String(accountRef).toLowerCase()}`
    : `tiktok:${businessProfileId}:${String(accountRef).toLowerCase()}`;
  return `revoked:${platform}:${hashIdentity(identity)}`;
}

const TOMBSTONE = /^revoked:(flow|tiktok):[0-9a-f]{16}$/;
// One exclusion entry as a set key. A TikTok tombstone keeps its candidate
// business profiles after "@" so matching can recompute the hash for the
// username this connector holds; the key itself never contains an account.
const tombstoneKey = (platform, tombstone, businessProfileIds) => {
  const match = TOMBSTONE.exec(String(tombstone ?? "").trim());
  if (!match) return null;
  const plat = String(platform ?? match[1]).trim().toLowerCase();
  if (plat !== match[1]) return null;
  if (plat !== "tiktok") return match[0];
  const profiles = (Array.isArray(businessProfileIds) ? businessProfileIds : [])
    .filter(id => typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id))
    .slice(0, 50);
  return profiles.length ? `${match[0]}@${profiles.join(",")}` : match[0];
};

export function parseExcludedAccounts(payload) {
  if (!payload || typeof payload !== "object") return null;
  // The list may sit on the payload itself or one level down (job / data /
  // result / status envelopes from claim and report responses).
  const sources = [payload, payload.job, payload.data, payload.result, payload.status]
    .filter(item => item && typeof item === "object");
  let found = null;
  for (const source of sources) {
    for (const field of EXCLUSION_FIELDS) {
      if (!Array.isArray(source[field])) continue;
      found ??= new Set();
      for (const entry of source[field]) {
        if (typeof entry === "string") {
          // A persisted tombstone key, or a bare account reference.
          const key = tombstoneKey(null, entry.split("@")[0],
            entry.includes("@") ? entry.split("@")[1].split(",") : undefined)
            ?? refKey(null, entry);
          if (key) found.add(key);
        } else if (entry && typeof entry === "object") {
          const key = entry.tombstone !== undefined
            ? tombstoneKey(entry.platform ?? entry.kind, entry.tombstone,
                entry.businessProfileIds)
            : refKey(entry.platform ?? entry.kind,
                entry.accountRef ?? entry.account ?? entry.email ?? entry.username ?? entry.handle);
          if (key) found.add(key);
        }
      }
    }
  }
  return found;
}

/** Normalises any exclusion input (Set, array of refs/entries, payload) to a Set. */
export function excludedSetOf(input) {
  if (!input) return new Set();
  if (input instanceof Set) return input;
  if (Array.isArray(input)) return parseExcludedAccounts({ excludedAccounts: input }) ?? new Set();
  return parseExcludedAccounts(input) ?? new Set();
}

/** Whether this account reference (optionally platform-scoped) is excluded. */
export function isExcludedAccount(ref, excluded, platform) {
  const set = excludedSetOf(excluded);
  if (!set.size || !ref) return false;
  const bare = refKey(null, ref);
  if (set.has(bare) || (platform && set.has(refKey(platform, ref)))
    || set.has(`flow:${bare}`) || set.has(`tiktok:${bare}`)) return true;
  // Hash tombstones: recompute for the account this connector holds.
  if (!platform || platform === "flow") {
    if (set.has(revokedAccountTombstone("flow", "", ref))) return true;
  }
  if (!platform || platform === "tiktok") {
    // The connector knows a TikTok window by username; the slot account is
    // `browser:<username>` (or an openId, which arrives as the ref itself).
    const candidates = [ref, `browser:${String(ref).replace(/^@/, "")}`];
    for (const key of set) {
      if (!key.startsWith("revoked:tiktok:")) continue;
      const [tombstone, profiles] = key.split("@");
      const profileIds = profiles ? profiles.split(",") : [""];
      for (const profileId of profileIds) {
        for (const candidate of candidates) {
          if (revokedAccountTombstone("tiktok", profileId, candidate) === tombstone)
            return true;
        }
      }
    }
  }
  return false;
}

const candidateExcluded = (candidate, excluded) =>
  candidate?.revoked === true || candidate?.excluded === true || candidate?.tombstoned === true
  || isExcludedAccount(candidate?.account, excluded, "flow");

export async function attemptAccount(candidate, credits, { use, readLive, remember }) {
  if (!(await use(candidate))) return { status: "unusable", candidate };
  const live = await readLive(candidate).catch(() => undefined);
  // The window shows another account than the one asked for: do not render on it.
  if (live?.account && candidate.account && live.account !== candidate.account)
    return { status: "wrong_account", candidate };
  if (Number.isFinite(live?.credits)) {
    remember(candidate, live.credits);
    if (live.credits < credits) return { status: "insufficient", candidate, liveCredits: live.credits };
    return { status: "chosen", candidate: { ...candidate, credits: live.credits }, liveCredits: live.credits };
  }
  return { status: "unreadable", candidate };
}

export async function chooseAccount(candidates, credits, deps) {
  const excluded = excludedSetOf(deps?.excludedAccounts ?? deps?.excludedAccountRefs);
  // Bounded attempts per window: when the WINDOW is broken (project
  // cannot open, tab gone, /u/N mapping stale) every account in it
  // fails the same way, and trying all nine rested all nine — the pool
  // locked itself out for 30 minutes while the panel showed 9 accounts
  // with credit (2026-12-18). Three unusable/wrong-account tries prove
  // a window fault; the rest of THAT window stays untouched, but other
  // windows/accounts are still tried (2026-12-21 Mukena no_profile).
  // The bound is PER WINDOW, not per pool (Mukena Selasa 2026-12-21):
  // three unusable accounts at the head of the richest-first list used
  // to return undefined without ever trying the remaining accounts, so
  // a 0-credit storyboard scene failed no_profile (percobaan 2/3) while
  // a usable account sat further down the same pool. Three failures in
  // ONE window prove that window is broken; other windows still get
  // their chance, and failed accounts rest via useAccount's problem.
  const unusableByWindow = new Map();
  const windowKey = candidate => candidate?.profile?.id ?? candidate?.profile?.cdpPort ?? "window";
  for (const candidate of candidates) {
    // A revoked account is never even tried, however rich its balance is.
    if (candidateExcluded(candidate, excluded)) continue;
    if ((unusableByWindow.get(windowKey(candidate)) ?? 0) >= 3) continue;
    const attempt = await attemptAccount(candidate, credits, deps);
    if (attempt.status === "chosen") return attempt.candidate;
    if (attempt.status === "unusable" || attempt.status === "wrong_account") {
      unusableByWindow.set(windowKey(candidate),
        (unusableByWindow.get(windowKey(candidate)) ?? 0) + 1);
      continue;
    }
    if (attempt.status === "unreadable") {
      // The balance could not be read now. The renderer reads Flow's balance itself before spending anything and
      // refuses a job it cannot pay for, so the remembered figure is good enough to try. (Legacy pool only: the
      // slot path in connector.mjs treats 'unreadable' more strictly, because it must not unlock a fallback.)
      return attempt.candidate;
    }
  }
  return undefined;
}

// --- Account-slot constraint (slice 4, hardened by review PR #59 Tinggi 3/4) ---

// Legacy slots name a profile `session-a`; connector reports call the same
// window `sesi-a`. Compare the suffix, exactly as the server does
// (src/lib/account-slot-queue.ts profileRefMatches), so a legacy profileRef
// still matches its window instead of blocking the job forever.
const profileRefKey = value => String(value ?? "").trim().toLowerCase().replace(/^(session|sesi)-/, "");
export const profileRefMatches = (a, b) => !!profileRefKey(a) && profileRefKey(a) === profileRefKey(b);

const text = value => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/**
 * The slot constraint a claimed job carries, or null for a legacy job.
 * Fallbacks exist only when the user explicitly allowed them on the active
 * slot; each fallback keeps its own machine/profileRef binding.
 */
export function slotConstraintOf(job) {
  if (!job?.slotId || !text(job?.slotAccountRef)) return null;
  const allowFallback = job.slotAllowFallback === true;
  return {
    excludedAccounts: [...(parseExcludedAccounts(job) ?? [])],
    active: {
      slotId: job.slotId, accountRef: text(job.slotAccountRef),
      machine: text(job.slotMachine), profileRef: text(job.slotProfileRef),
    },
    allowFallback,
    fallbacks: allowFallback && Array.isArray(job.slotFallbacks)
      ? job.slotFallbacks
          .filter(item => item && text(item.accountRef))
          .map(item => ({
            slotId: item.slotId, accountRef: text(item.accountRef),
            machine: text(item.machine), profileRef: text(item.profileRef),
          }))
      : [],
  };
}

/**
 * Whether a local candidate may serve one slot entry (active or fallback).
 * The account must match, and when the slot is bound to a machine or a
 * Chrome window (profileRef) the candidate must be on exactly that machine
 * and in exactly that window — the same account signed in to two windows
 * must never render from the wrong one. A bound machine with an unknown
 * local machine name fails closed.
 */
export function candidateMatchesSlot(candidate, slot, machine) {
  if (!candidate?.account || !slot?.accountRef) return false;
  if (String(candidate.account).trim().toLowerCase() !== slot.accountRef.trim().toLowerCase()) return false;
  if (slot.machine && (!text(machine) || text(machine) !== slot.machine)) return false;
  if (slot.profileRef) {
    const windowRef = candidate.profileRef ?? candidate.profile?.id;
    if (!windowRef || !profileRefMatches(windowRef, slot.profileRef)) return false;
  }
  return true;
}

/**
 * Chooses the account for a slot job (review PR #59, Tinggi 3/4).
 *
 * The approved fallback is "only when the active account's balance is not
 * enough" — nothing else. The active account's LIVE balance must be proven
 * below `credits` before any fallback is tried. Not detected on this
 * machine, resting, age-gated, needing login, unreachable, showing another
 * account, or an unreadable balance (without a remembered balance that
 * covers the job) all park the job as not_ready instead of falling back.
 *
 *   readyFor(slot) -> local candidates matching that slot entry
 *                     (account + machine + profileRef) and ready to try
 *   use/readLive/remember -> as in attemptAccount
 *
 * @param {any} constraint
 * @param {number} credits
 * @param {{ readyFor: Function, use: Function, readLive: Function, remember: Function,
 *   excludedAccounts?: any, excludedAccountRefs?: any }} deps
 * Returns { found } (candidate tagged slotId/usedFallback) or
 * { wait: 'active_flow_slot_not_ready' | 'active_flow_slot_insufficient' }.
 * Nothing is spent on any path; the caller parks with a charged:0
 * attestation.
 */
export async function chooseSlotAccount(constraint, credits, { readyFor, use, readLive, remember, excludedAccounts = undefined, excludedAccountRefs = undefined }) {
  const deps = { use, readLive, remember };
  const excluded = excludedSetOf(excludedAccounts ?? excludedAccountRefs ?? constraint.excludedAccounts);
  // The active account itself was revoked: park without touching its window,
  // and never fall back (fallback is only for a proven-insufficient balance).
  if (isExcludedAccount(constraint.active.accountRef, excluded, "flow"))
    return { wait: "active_flow_slot_not_ready" };
  let activeInsufficient = false;
  for (const candidate of readyFor(constraint.active).filter(item => !candidateExcluded(item, excluded))) {
    const tagged = { ...candidate, slotId: constraint.active.slotId, usedFallback: false };
    const attempt = await attemptAccount(tagged, credits, deps);
    if (attempt.status === "chosen") return { found: attempt.candidate };
    if (attempt.status === "insufficient") { activeInsufficient = true; break; }
    if (attempt.status === "unreadable" && typeof candidate.credits === "number" && candidate.credits >= credits)
      return { found: tagged }; // remembered balance covers it; the renderer re-checks Flow before spending
    // unusable / wrong_account / unreadable without a covering balance:
    // another window of the same active account may still serve.
  }
  if (!activeInsufficient) return { wait: "active_flow_slot_not_ready" };
  // The active account's live balance is proven insufficient: the one case
  // the approved fallback covers.
  if (constraint.allowFallback) {
    for (const slot of constraint.fallbacks) {
      if (isExcludedAccount(slot.accountRef, excluded, "flow")) continue;
      for (const candidate of readyFor(slot).filter(item => !candidateExcluded(item, excluded))) {
        const tagged = { ...candidate, slotId: slot.slotId, usedFallback: true };
        const attempt = await attemptAccount(tagged, credits, deps);
        if (attempt.status === "chosen") return { found: attempt.candidate };
        if (attempt.status === "unreadable" && typeof candidate.credits === "number" && candidate.credits >= credits)
          return { found: tagged };
      }
    }
  }
  return { wait: "active_flow_slot_insufficient" };
}

// --- Problem recovery ---
//
// A problem rests the account; when the rest ends the problem must clear
// by itself, or affinity keeps refusing the account forever and no job
// can ever prove it recovered (only a manual rescan cleared it). This
// covers transient problems (flow_not_ready / usage limit) AND the
// non-transient ones useAccount records (account_not_in_window,
// account_switch_failed, account_mismatch, reauth_required, unknown
// codes): those rest, then a refresh/inspect after the problem was
// recorded (or the rest simply elapsing) clears them so the account is
// tried again and either works or rests again with a fresh reason.
// Age-gate problems stay: those need the owner in the window, and only
// an inspect that finds the window READY on that account clears them.
// The rest end is persisted on the account row itself (restingUntil,
// saved in profiles.json), so a connector restart does not clear a
// usage-limit rest before its refill. `restingUntilOf(account)` returns
// the in-memory rest end (epoch ms); the row's own restingUntil is
// honoured too, whichever is later. Mutates the account rows (the
// connector's own known list) and returns how many recovered.
const AGE_PROBLEMS = new Set(["account_age_restricted", "AGE_RESTRICTED"]);
export const PROBLEM_REST_MS = 30 * 60_000;
export function recoverProblemAccounts(accounts, restingUntilOf, now = Date.now(),
  { refreshedAt = 0 } = {}) {
  let recovered = 0;
  for (const account of accounts ?? []) {
    if (!account?.problem || AGE_PROBLEMS.has(account.problem) ||
        account.gate === "AGE_RESTRICTED") continue;
    const until = Math.max(Number(restingUntilOf?.(account) ?? 0) || 0,
      Number(account.restingUntil ?? 0) || 0);
    if (until > now) continue; // still resting: problem stands
    const problemAt = Number(account.problemAt ?? 0) || 0;
    // A recorded rest that has elapsed, a refresh/inspect after the
    // problem was recorded, or a legacy problem with no timestamps at
    // all (pre-rest rows) may recover. A fresh problem with neither a
    // rest nor a later refresh stands until one of those happens, so a
    // restart alone never instantly retries a just-failed account.
    if (!until && problemAt && refreshedAt <= problemAt &&
        now - problemAt < PROBLEM_REST_MS) continue;
    delete account.problem;
    delete account.problemAt;
    delete account.restingUntil;
    recovered++;
  }
  return recovered;
}

/**
 * Records a problem on an account row with its rest, persisted by the
 * caller's save(): the code is a known code only (raw error text never
 * lands in the row/report), problemAt stamps when, and restingUntil is
 * when recovery may clear it. Age-gate problems get no rest: they clear
 * only when an inspect finds the window READY on that account.
 */
const KNOWN_PROBLEM_CODES = new Set(["account_age_restricted",
  "account_not_in_window", "account_switch_failed", "account_mismatch",
  "account_not_detected", "reauth_required", "flow_not_ready", "project_open_failed",
  "flow_usage_limit", "usage_limit", "unavailable"]);
/** @param {any} account @param {string} rawCode @param {number} [now] @param {number} [restMs] */
export function recordAccountProblem(account, rawCode, now = Date.now(),
  restMs = undefined) {
  if (!account) return undefined;
  const code = KNOWN_PROBLEM_CODES.has(rawCode) ? rawCode : "account_switch_failed";
  // A UI project-open failure is not a balance/account fault: rest briefly
  // so the next job/scan retries soon instead of losing the account 30 min.
  // Window-level faults (project/tab/switch/mapping) are not this
  // account's fault: a short rest, never 30 minutes per account.
  const WINDOW_CODES = new Set(["project_open_failed", "account_switch_failed",
    "account_mismatch", "account_not_in_window", "account_not_detected", "unavailable"]);
  if (restMs === undefined) restMs = WINDOW_CODES.has(code) ? 2 * 60_000 : PROBLEM_REST_MS;
  account.problem = code;
  account.problemAt = now;
  if (AGE_PROBLEMS.has(code)) delete account.restingUntil;
  else account.restingUntil = now + restMs;
  return code;
}

// --- 0-credit stills (storyboard/character): candidate order + rotation ---
// Audit 2026-12-21: candidates(0) sorted by balance descending with an
// unread balance as -1, so a known-0 account was tried BEFORE an unread
// one for a free still — and Flow then quoted it a price / refused,
// while an unread account might have drawn it free. Order is now:
// known positive balance first (richest first), then balance not yet
// read, then known 0. For a paid job the caller already filtered out
// balances below the price; unread still ranks after proven-positive.
export function compareCandidatesForCredits(a, b) {
  const rank = item => typeof item?.credits === "number"
    ? (item.credits > 0 ? 0 : 2) : 1;
  const byRank = rank(a) - rank(b);
  if (byRank) return byRank;
  return (typeof b?.credits === "number" ? b.credits : -1) -
    (typeof a?.credits === "number" ? a.credits : -1);
}

// Whether a failed still draw should rotate to the next account (and how
// long the failed account rests), by mapped fail code. Before this only
// flow_not_ready rotated: a usage-limited / policy-refusing / quoting
// account failed the whole scene, the server requeued it, and the same
// account was picked again. Rotation is bounded by the caller (max 4
// accounts per scene); a code not listed here (prompt missing, product
// reference gone, finish failure) is not an account fault and does not
// rotate or rest anyone.
const DRAW_ROTATION_REST_MS = {
  flow_not_ready: 3 * 60_000,
  flow_usage_limit: 30 * 60_000,
  flow_policy_refused: 60_000,
  flow_render_timeout: 3 * 60_000,
  flow_ui_changed: 5 * 60_000,
  flow_page_changed: 5 * 60_000,
  flow_quote_exceeded: 10 * 60_000,
  insufficient_credits: 10 * 60_000,
  flow_balance_wait: 5 * 60_000,
  flow_unreachable: 3 * 60_000,
  flow_host_unavailable: 5 * 60_000,
  flow_queue_failed: 3 * 60_000,
  flow_render_failed: 3 * 60_000,
  flow_file_missing: 3 * 60_000,
  flow_file_empty: 3 * 60_000,
  chrome_unreachable: 3 * 60_000,
  cdp_unreachable: 3 * 60_000,
  rate_limited: 10 * 60_000,
  no_profile: 60_000,
};
/** @param {string} code @param {{signedIn?: boolean, inProject?: boolean}} [error] */
export function drawRotationFor(code, error = undefined) {
  // flow_not_ready with signedIn but NO project open is a window fault,
  // not this account's fault: rotating rested every healthy account in
  // the same window 3 minutes each and the scene still failed
  // (2026-12-24). Stop without resting anyone; the server requeues the
  // scene as infra (attempts untouched) and the next claim's
  // switchAccount opens a project first.
  if (code === "flow_not_ready" && error?.signedIn === true && error?.inProject === false)
    return { rotate: false, restMs: 0, windowFault: true };
  const restMs = DRAW_ROTATION_REST_MS[code];
  return restMs ? { rotate: true, restMs } : { rotate: false, restMs: 0 };
}
export const DRAW_MAX_ACCOUNTS = 4;
