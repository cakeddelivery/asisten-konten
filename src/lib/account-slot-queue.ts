import { activeSlot, normalizeSlots, retentionValid, slotLimit, slotsOf, type AccountSlot, type LegacySlotSource, type PlanId } from './account-slots';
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

export type ClaimAffinityInput = {
  machine?: string;
  flowAccounts?: string[];
  // Detected (account, profile) pairs, when the connector reports them.
  // The current connector reports accounts only; profile affinity is then
  // checked as far as the data allows (account + machine) and the stored
  // profileRef constraint is still carried on the job.
  flowProfiles?: { accountRef: string; profileRef: string; machine?: string }[];
};

// Legacy slots name a profile `session-a`; connector reports call the same
// window `sesi-a`. Compare the suffix so a legacy profileRef still matches
// its window instead of blocking the job forever.
const profileRefKey = (value: string) => value.trim().toLowerCase().replace(/^(session|sesi)-/, '');
export const profileRefMatches = (a: string, b: string) => profileRefKey(a) === profileRefKey(b);

/**
 * Whether this claiming machine may take a job under this constraint. The
 * machine is required while slot control is on (an unnamed machine cannot
 * prove it holds the active account), it must actually detect the active
 * account — or an explicitly allowed fallback account — on itself, a bound
 * machine must match exactly, and when the claim reports profile pairs a
 * bound profileRef must match the detected window for that account.
 */
export function slotAffinity(
  constraint: FlowSlotConstraint,
  claim: ClaimAffinityInput,
): { ok: true; via: 'active' | 'fallback' } | { ok: false; reason: 'machine_required' | 'account_not_detected' } {
  const machine = claim.machine?.trim();
  if (!machine) return { ok: false, reason: 'machine_required' };
  const detected = new Set((claim.flowAccounts ?? []).map(account => account.trim().toLowerCase()));
  for (const pair of claim.flowProfiles ?? []) detected.add(pair.accountRef.trim().toLowerCase());
  const pairs = claim.flowProfiles ?? [];
  const serves = (item: { accountRef: string; machine?: string; profileRef?: string }) => {
    if (item.machine && item.machine !== machine) return false;
    if (!detected.has(item.accountRef.toLowerCase())) return false;
    if (item.profileRef && pairs.length) {
      return pairs.some(pair => pair.accountRef.trim().toLowerCase() === item.accountRef.toLowerCase() &&
        profileRefMatches(pair.profileRef, item.profileRef!) &&
        (!pair.machine || pair.machine === machine));
    }
    return true;
  };
  if (serves(constraint)) return { ok: true, via: 'active' };
  if (constraint.allowFallback && constraint.fallbackSlots.some(serves)) return { ok: true, via: 'fallback' };
  return { ok: false, reason: 'account_not_detected' };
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
