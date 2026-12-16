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
  for (const candidate of candidates) {
    const attempt = await attemptAccount(candidate, credits, deps);
    if (attempt.status === "chosen") return attempt.candidate;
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
 * Returns { found } (candidate tagged slotId/usedFallback) or
 * { wait: 'active_flow_slot_not_ready' | 'active_flow_slot_insufficient' }.
 * Nothing is spent on any path; the caller parks with a charged:0
 * attestation.
 */
export async function chooseSlotAccount(constraint, credits, { readyFor, use, readLive, remember }) {
  const deps = { use, readLive, remember };
  let activeInsufficient = false;
  for (const candidate of readyFor(constraint.active)) {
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
      for (const candidate of readyFor(slot)) {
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
