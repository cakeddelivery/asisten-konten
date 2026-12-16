import { activeSlot, normalizeSlots, slotsOf, type AccountSlot, type LegacySlotSource } from './account-slots';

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

export type FlowSlotConstraint = {
  slotId: string;
  accountRef: string;
  businessProfileId: string;
  allowFallback: boolean;
  fallbackSlots: { slotId: string; accountRef: string }[];
};

export type FlowSlotQueueDecision =
  | { ok: true; constraint: FlowSlotConstraint }
  | { ok: false; code: 'no_active_flow_slot' | 'active_flow_slot_unconnected'; businessProfileId: string; slotId?: string };

/** The Flow constraint a job for this business profile must carry. */
export function flowSlotConstraint(
  data: LegacySlotSource,
  businessProfileId: string,
): FlowSlotQueueDecision {
  const slots = normalizeSlots(slotsOf(data)).filter(slot =>
    slot.platform === 'flow' && slot.businessProfileId === businessProfileId);
  const active = activeSlot(slots, 'flow', businessProfileId);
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
      allowFallback,
      fallbackSlots: allowFallback
        ? slots.filter((slot): slot is AccountSlot & { accountRef: string } =>
            slot.id !== active.id && !!slot.accountRef)
          .map(slot => ({ slotId: slot.id, accountRef: slot.accountRef.toLowerCase() }))
        : [],
    },
  };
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
