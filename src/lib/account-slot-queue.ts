import { activeSlot, isRevokedAccount, normalizeSlots, retentionValid, slotLimit, slotsOf, type AccountSlot, type LegacySlotSource, type PlanId } from './account-slots';
import { effectivePlan, type Account } from './accounts';

// Queue control for account slots. This module only decides which detected
// Flow account a render job may use; it never sees a cookie/session value.
// The flag defaults to off so the existing richest-account connector pool
// keeps its current behaviour until the internal rollout is switched on.

export const accountSlotModes = ['off', 'internal', 'on'] as const;
export type AccountSlotMode = (typeof accountSlotModes)[number];

export function accountSlotMode(env: Record<string, string | undefined> = process.env): AccountSlotMode {
  const value = env.ASIKO_ACCOUNT_SLOTS?.trim().toLowerCase();
  return value === 'internal' || value === 'on' ? value : 'off';
}

/**
 * Whether slot control applies to this queue. The connector queue currently
 * serves the shared production workspace (super-admin/internal). Ordinary
 * user workspaces do not enter this queue yet, so `internal` and `on` both
 * apply there; `on` is the documented switch for when that changes.
 */
export function accountSlotsEnabled(
  env: Record<string, string | undefined> = process.env,
  sharedProductionWorkspace = true,
): boolean {
  return sharedProductionWorkspace && accountSlotMode(env) !== 'off';
}

/**
 * Who may see/use the slot API and page for a mode. `off` hides both for
 * everyone (the legacy pool is in charge, so the UI must not promise
 * active-account-only); `internal` is super-admin only; `on` is every
 * signed-in account. The server enforces this; hiding the tab is cosmetic.
 */
export function accountSlotsAccess(
  env: Record<string, string | undefined> = process.env,
  role: string | undefined = undefined,
): { mode: AccountSlotMode; allowed: boolean } {
  const mode = accountSlotMode(env);
  return { mode, allowed: mode === 'on' || (mode === 'internal' && role === 'super_admin') };
}

export type FlowSlotConstraint = {
  slotId: string;
  accountRef: string;
  businessProfileId: string;
  machine?: string;
  profileRef?: string;
  allowFallback: boolean;
  fallbackSlots: { slotId: string; accountRef: string; machine?: string; profileRef?: string }[];
};

export type FlowSlotQueueDecision =
  | { ok: true; constraint: FlowSlotConstraint }
  | { ok: false; code: 'no_active_flow_slot' | 'active_flow_slot_unconnected'; businessProfileId: string; slotId?: string };

/** The Flow constraint a job for this business profile must carry. */
export function flowSlotConstraint(
  data: LegacySlotSource,
  businessProfileId: string,
  planId?: PlanId,
): FlowSlotQueueDecision {
  const allFlow = normalizeSlots(slotsOf(data, planId)).filter(slot => slot.platform === 'flow');
  const slots = allFlow.filter(slot => slot.businessProfileId === businessProfileId);
  const active = activeSlot(slots, 'flow', businessProfileId);
  // A downgrade left more Flow slots than the plan allows and the user has
  // not retained this one: it must not render until they choose.
  if (active && planId && allFlow.length > slotLimit(planId, 'flow') && active.planRetained !== true) {
    return { ok: false, code: 'no_active_flow_slot', businessProfileId, slotId: active.id };
  }
  if (!active) return { ok: false, code: 'no_active_flow_slot', businessProfileId };
  // A stored slot whose account was revoked (tombstone beside it) must not
  // render: revocation wins over a stale activation.
  if (isRevokedAccount(data.accountSlotTombstones, 'flow', businessProfileId, active.accountRef)) {
    return { ok: false, code: 'no_active_flow_slot', businessProfileId, slotId: active.id };
  }
  if (!active.accountRef) {
    return { ok: false, code: 'active_flow_slot_unconnected', businessProfileId, slotId: active.id };
  }
  const allowFallback = active.allowFallback === true;
  return {
    ok: true,
    constraint: {
      slotId: active.id,
      accountRef: active.accountRef.toLowerCase(),
      businessProfileId,
      ...(active.machine ? { machine: active.machine } : {}),
      ...(active.profileRef ? { profileRef: active.profileRef } : {}),
      allowFallback,
      fallbackSlots: allowFallback
        ? slots.filter((slot): slot is AccountSlot & { accountRef: string } =>
            slot.id !== active.id && !!slot.accountRef &&
            !isRevokedAccount(data.accountSlotTombstones, 'flow', businessProfileId, slot.accountRef) &&
            // Fallback is same-machine only, explicitly: the connector can
            // only prove the active balance insufficient live on the machine
            // holding the active account. A fallback bound to another
            // machine is not offered at all, so no job is handed to a
            // fallback-only machine to claim and park.
            !(active.machine && slot.machine && active.machine !== slot.machine) &&
            // Over the plan limit, only slots retained under the plan in
            // force may render, fallback included.
            (!planId || allFlow.length <= slotLimit(planId, 'flow') || retentionValid(slot, planId)))
          .map(slot => ({ slotId: slot.id, accountRef: slot.accountRef.toLowerCase(), ...(slot.machine ? { machine: slot.machine } : {}), ...(slot.profileRef ? { profileRef: slot.profileRef } : {}) }))
        : [],
    },
  };
}

/**
 * The one plan source for API, UI, and queue. The account-slots API/UI use
 * effectivePlan(account): a super-admin is always Business (unlimited Flow
 * slots), whatever workspace.plan says. The queue must use the same plan or
 * a shared production workspace holding more slots than its stored Free
 * plan allows parks every job as "no active slot" while the UI shows
 * unlimited, and reconciliation re-parks it forever.
 *
 * - With an account: exactly effectivePlan(account), as the API computes.
 * - The shared production workspace (the only workspace this queue serves
 *   today, owned by the super-admin/internal operator): the super-admin
 *   effective plan, never the stored workspace.plan.
 * - An ordinary user's workspace without an account at hand: its stored
 *   workspace plan, unchanged.
 */
export function queuePlanId(
  input: {
    workspacePlan?: PlanId;
    account?: Pick<Account, 'role' | 'plan' | 'planUntil'> | null;
    sharedProductionWorkspace?: boolean;
  },
  now = Date.now(),
): PlanId {
  if (input.account) return effectivePlan(input.account, now);
  if (input.sharedProductionWorkspace) {
    return effectivePlan({ role: 'super_admin', plan: input.workspacePlan ?? 'FREE', planUntil: null }, now);
  }
  return input.workspacePlan ?? 'FREE';
}

/** flowSlotConstraint with the queue's plan resolved by queuePlanId. */
export function queueFlowSlotConstraint(
  data: LegacySlotSource,
  businessProfileId: string,
  input: Parameters<typeof queuePlanId>[0],
  now = Date.now(),
): FlowSlotQueueDecision {
  return flowSlotConstraint(data, businessProfileId, queuePlanId(input, now));
}

export type ClaimFlowProfile = {
  accountRef: string; profileRef: string; machine?: string;
  // Readiness as the connector last saw it. Absent fields mean "unknown"
  // (an older connector): the account is then tried and its balance is read
  // live before anything is spent, exactly as before. A field that is
  // present and says not-ready is enforced here, so a resting / age-gated /
  // problem / under-funded account never claims a job just to park it.
  credits?: number | null; gate?: string; problem?: string;
  resting?: boolean; restingUntil?: number; status?: string;
};

export type ClaimAffinityInput = {
  machine?: string;
  // Machine-level readiness when the connector reports it: a resource-held
  // or already-busy machine must not claim a slot job just to park it.
  held?: boolean;
  busy?: boolean;
  flowAccounts?: string[];
  // Detected (account, profile) pairs, when the connector reports them.
  // When the key is present at all (even empty) the pairs are the
  // authoritative ready list: an account only in flowAccounts does not
  // serve. Absent entirely (older connector), flowAccounts still serves an
  // unbound slot, but never a profileRef-bound one.
  flowProfiles?: ClaimFlowProfile[];
};

/** Whether a reported account window is ready to render right now. */
export function flowProfileReady(
  pair: Pick<ClaimFlowProfile, 'credits' | 'gate' | 'problem' | 'resting' | 'restingUntil' | 'status'>,
  creditsNeeded?: number,
  now = Date.now(),
): boolean {
  if (pair.gate || pair.problem) return false;
  if (pair.resting === true) return false;
  if (typeof pair.restingUntil === 'number' && pair.restingUntil > now) return false;
  if (pair.status && pair.status !== 'READY') return false;
  // An unread balance is not proof of poverty: it is read live before spend.
  if (creditsNeeded !== undefined && typeof pair.credits === 'number' && pair.credits < creditsNeeded) return false;
  return true;
}

/**
 * Shape check for a slot constraint before it is attached to a claimed job:
 * a malformed constraint must park the job with a visible reason instead of
 * being handed to a connector that will refuse it every poll.
 */
export function validSlotConstraint(constraint: FlowSlotConstraint): boolean {
  const text = (value: unknown, max: number) =>
    typeof value === 'string' && value.trim().length > 0 && value.length <= max;
  const account = (value: unknown) => text(value, 254) && /^[^\s@]+@[^\s@]+$/.test(value as string);
  if (!text(constraint.slotId, 160) || !account(constraint.accountRef) ||
    !text(constraint.businessProfileId, 80)) return false;
  if (constraint.machine !== undefined && !text(constraint.machine, 80)) return false;
  if (constraint.profileRef !== undefined &&
    (!text(constraint.profileRef, 80) || !profileRefKey(constraint.profileRef))) return false;
  if (typeof constraint.allowFallback !== 'boolean' || !Array.isArray(constraint.fallbackSlots)) return false;
  if (!constraint.allowFallback && constraint.fallbackSlots.length) return false;
  if (constraint.fallbackSlots.length > 50) return false;
  const seen = new Set<string>([constraint.slotId]);
  for (const fallback of constraint.fallbackSlots) {
    if (!text(fallback.slotId, 160) || !account(fallback.accountRef)) return false;
    if (fallback.machine !== undefined && !text(fallback.machine, 80)) return false;
    // Same-machine fallback only: a fallback bound elsewhere is malformed.
    if (constraint.machine && fallback.machine && fallback.machine !== constraint.machine) return false;
    if (fallback.profileRef !== undefined &&
      (!text(fallback.profileRef, 80) || !profileRefKey(fallback.profileRef))) return false;
    if (seen.has(fallback.slotId)) return false;
    if (fallback.accountRef.toLowerCase() === constraint.accountRef.toLowerCase()) return false;
    seen.add(fallback.slotId);
  }
  return true;
}

// Legacy slots name a profile `session-a`; connector reports call the same
// window `sesi-a`. Compare the suffix so a legacy profileRef still matches
// its window instead of blocking the job forever.
const profileRefKey = (value: string) => value.trim().toLowerCase().replace(/^(session|sesi)-/, '');
export const profileRefMatches = (a: string, b: string) => profileRefKey(a) === profileRefKey(b);

export type SlotAffinityReason =
  | 'machine_required' | 'machine_mismatch' | 'account_not_detected'
  | 'profile_not_detected' | 'account_not_ready';

/**
 * Whether this claiming machine may take a job under this constraint. The
 * machine is required while slot control is on (an unnamed machine cannot
 * prove it holds the active account), it must actually detect the active
 * account — or an explicitly allowed fallback account — on itself, a bound
 * machine must match exactly, and a bound profileRef is mandatory: only a
 * reported (account, profileRef) pair on this machine serves, never a bare
 * account listing. Reported readiness (gate/problem/resting/status/known
 * balance below the job's estimate) also blocks the claim, so an unready
 * machine leaves the job queued instead of claiming and parking it.
 * Fallback never crosses machines: it requires the active account detected
 * on this same machine with a known balance below the job's estimate.
 */
export function slotAffinity(
  constraint: FlowSlotConstraint,
  claim: ClaimAffinityInput,
  options: { creditsNeeded?: number; now?: number } = {},
): { ok: true; via: 'active' | 'fallback' } | { ok: false; reason: SlotAffinityReason } {
  const machine = claim.machine?.trim();
  if (!machine) return { ok: false, reason: 'machine_required' };
  if (claim.held === true || claim.busy === true) {
    return { ok: false, reason: 'account_not_ready' };
  }
  const now = options.now ?? Date.now();
  const detected = new Set((claim.flowAccounts ?? []).map(account => account.trim().toLowerCase()));
  const pairs = claim.flowProfiles;
  const check = (item: { accountRef: string; machine?: string; profileRef?: string }):
    'ok' | SlotAffinityReason => {
    if (item.machine && item.machine !== machine) return 'machine_mismatch';
    const account = item.accountRef.toLowerCase();
    if (pairs !== undefined) {
      const mine = pairs.filter(pair => pair.accountRef.trim().toLowerCase() === account &&
        (!pair.machine || pair.machine === machine));
      if (!mine.length) return detected.has(account) && item.profileRef
        ? 'profile_not_detected' : 'account_not_detected';
      const windowed = item.profileRef
        ? mine.filter(pair => profileRefMatches(pair.profileRef, item.profileRef!))
        : mine;
      if (!windowed.length) return 'profile_not_detected';
      return windowed.some(pair => flowProfileReady(pair, options.creditsNeeded, now))
        ? 'ok' : 'account_not_ready';
    }
    // No pairs reported at all (older connector): a bare account listing
    // serves only an unbound slot; a profileRef-bound slot stays queued
    // for a connector that can prove the window.
    if (item.profileRef) return detected.has(account) ? 'profile_not_detected' : 'account_not_detected';
    return detected.has(account) ? 'ok' : 'account_not_detected';
  };
  const active = check(constraint);
  if (active === 'ok') return { ok: true, via: 'active' };
  // Fallback is same-machine only, and only for a proven-insufficient
  // balance: this machine must itself detect the active account (bound
  // window included), healthy except a known balance below this job's
  // estimate. A fallback-only machine (active account elsewhere), an
  // active account that is problem/resting/gated/disconnected, an unknown
  // balance, or a connector reporting no window pairs can never take the
  // job via fallback — it stays queued with the active reason named,
  // instead of claim-then-park cycles.
  const activeProvenInsufficientHere = (() => {
    if (!constraint.allowFallback || pairs === undefined ||
      options.creditsNeeded === undefined) return false;
    if (constraint.machine && constraint.machine !== machine) return false;
    const account = constraint.accountRef.toLowerCase();
    return pairs.some(pair =>
      pair.accountRef.trim().toLowerCase() === account &&
      (!pair.machine || pair.machine === machine) &&
      (!constraint.profileRef || profileRefMatches(pair.profileRef, constraint.profileRef)) &&
      !pair.gate && !pair.problem && pair.resting !== true &&
      !(typeof pair.restingUntil === 'number' && pair.restingUntil > now) &&
      (!pair.status || pair.status === 'READY') &&
      typeof pair.credits === 'number' && pair.credits < options.creditsNeeded!);
  })();
  if (activeProvenInsufficientHere) {
    for (const fallback of constraint.fallbackSlots) {
      if (fallback.machine && fallback.machine !== machine) continue;
      if (check(fallback) === 'ok') return { ok: true, via: 'fallback' };
    }
  }
  return { ok: false, reason: active };
}

export type MachineReportLike = {
  machine: string; fresh: boolean;
  worker?: { renderer?: unknown; busy?: unknown };
  resources?: { held?: unknown };
  profiles?: {
    id?: unknown; status?: unknown; account?: unknown; credits?: unknown;
    accounts?: { account?: unknown; credits?: unknown; gate?: unknown; problem?: unknown;
      resting?: unknown; restingUntil?: unknown }[];
  }[];
};

/**
 * Whether the active account is healthy on another fresh machine right now.
 * A fallback-only machine must not jump ahead of it: the job stays queued
 * for the machine that holds the active account, and only when that report
 * goes stale (or the account stops being ready) may fallback take it. The
 * claiming machine's own report never defers it — its claim list is the
 * fresher word about itself.
 */
export function activeSlotHealthyElsewhere(
  constraint: FlowSlotConstraint,
  reports: readonly MachineReportLike[],
  claimMachine: string,
  options: { creditsNeeded?: number; now?: number } = {},
): boolean {
  const now = options.now ?? Date.now();
  const account = constraint.accountRef.toLowerCase();
  return reports.some(report => {
    if (!report.fresh || report.machine === claimMachine) return false;
    // A machine that cannot take work now (no renderer, busy rendering, or
    // resource-held) must not defer fallback forever just by reporting.
    if (report.worker && (report.worker.renderer === false || report.worker.busy === true)) return false;
    if (report.resources?.held === true) return false;
    if (constraint.machine && constraint.machine !== report.machine) return false;
    return (report.profiles ?? []).some(profile => {
      if (constraint.profileRef && !profileRefMatches(String(profile.id ?? ''), constraint.profileRef)) return false;
      const status = typeof profile.status === 'string' ? profile.status : undefined;
      const list = profile.accounts?.length
        ? profile.accounts
        : typeof profile.account === 'string' ? [{ account: profile.account, credits: profile.credits }] : [];
      return list.some(item => typeof item.account === 'string' &&
        item.account.toLowerCase() === account &&
        flowProfileReady({
          credits: typeof item.credits === 'number' ? item.credits : null,
          gate: typeof item.gate === 'string' ? item.gate : undefined,
          problem: typeof item.problem === 'string' ? item.problem : undefined,
          resting: item.resting === true,
          restingUntil: typeof item.restingUntil === 'number' ? item.restingUntil : undefined,
          status,
        }, options.creditsNeeded, now));
    });
  });
}

export const slotWaitCodes = [
  'no_active_flow_slot',
  'active_flow_slot_unconnected',
  'active_flow_slot_insufficient',
  'active_flow_slot_not_ready',
] as const;
export type SlotWaitCode = (typeof slotWaitCodes)[number];

export const isSlotWaitCode = (code: string | null | undefined): code is SlotWaitCode =>
  !!code && (slotWaitCodes as readonly string[]).includes(code);

// Plain-language reason a job is waiting, for queue/status surfaces: a
// queued affinity wait must never be silent about why nothing claimed it.
export const queueWaitReasonLabels: Record<string, string> = {
  no_active_flow_slot: 'Belum ada akun Flow aktif yang dipilih.',
  active_flow_slot_unconnected: 'Akun Flow aktif belum terhubung.',
  active_flow_slot_insufficient: 'Saldo akun Flow aktif belum cukup.',
  active_flow_slot_not_ready: 'Akun Flow aktif belum siap dipakai.',
  active_flow_slot_not_detected: 'Akun Flow aktif tidak terdeteksi di mesin yang melapor.',
  active_flow_slot_profile_not_detected: 'Jendela Flow akun aktif tidak terdeteksi di mesin ini.',
  active_flow_slot_machine_mismatch: 'Akun Flow aktif terikat ke mesin lain.',
  active_flow_slot_on_other_machine: 'Akun Flow aktif sehat di mesin lain; menunggu mesin itu.',
  connector_capability_required: 'Connector belum mendukung kendali akun.',
  connector_machine_required: 'Connector belum menyebutkan nama mesinnya.',
  brief_invalid: 'Brief video belum lengkap atau tidak terbaca.',
  slot_constraint_invalid: 'Pengaturan akun untuk video ini tidak valid.',
  draft_not_found: 'Draft video tidak ditemukan.',
};
export const queueWaitReasonLabel = (code: string | null | undefined): string | undefined =>
  code ? queueWaitReasonLabels[code] : undefined;
