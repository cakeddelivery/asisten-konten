import { z } from 'zod';
import { plans } from './plans';

// Account slots are user-controlled metadata over sessions that stay inside a
// connector Chrome profile. A slot never carries a Google/TikTok cookie or
// session value: accountRef is only the detected email/openId, profileRef is
// only the connector window/profile identifier, and machine is its hostname.

export const accountSlotPlatforms = ['flow', 'tiktok'] as const;
export type AccountSlotPlatform = (typeof accountSlotPlatforms)[number];
export type PlanId = (typeof plans)[number]['id'];

const slotId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,159}$/);
const profileId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const shortText = (max: number) => z.string().trim().min(1).max(max);

export const accountSlotSchema = z.strictObject({
  id: slotId,
  platform: z.enum(accountSlotPlatforms),
  label: shortText(80),
  businessProfileId: profileId,
  machine: shortText(80).optional(),
  profileRef: shortText(80).optional(),
  accountRef: shortText(254).optional(),
  handle: shortText(80).optional(),
  active: z.boolean(),
  // Flow only, and false unless the user explicitly turns it on. When false a
  // job may use the active slot only; ASIKO must not move to another account.
  allowFallback: z.boolean().optional(),
  // Downgrade retention: true/false only matters when the workspace holds
  // more slots than the current plan allows. The user chooses which slots
  // stay usable; non-retained slots are shown but cannot be activated.
  planRetained: z.boolean().optional(),
  credits: z.number().int().min(0).max(1_000_000).optional(),
  creditsReadAt: z.iso.datetime().optional(),
  resetAt: z.iso.datetime().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().optional(),
  lastErrorCode: shortText(80).optional(),
});

export type AccountSlot = z.infer<typeof accountSlotSchema>;

export type LegacySlotSource = {
  accountSlots?: AccountSlot[];
  accountSlotTombstones?: string[];
  activeProfileId?: string;
  profiles?: { id: string; name?: string; tiktokAccountId?: string }[];
  flowAccounts?: {
    email: string;
    credits: number;
    updatedAt: string;
    sessionId?: 'A' | 'B';
    status?: 'CONNECTED' | 'REAUTH_REQUIRED' | 'UNAVAILABLE';
  }[];
};

export type SlotResult =
  | { ok: true; slots: AccountSlot[] }
  | { ok: false; code: 'slot_limit' | 'slot_limit_downgrade' | 'duplicate_slot' | 'duplicate_account' | 'slot_not_found' | 'tiktok_profile_occupied' };

export function planOf(planId: PlanId | undefined) {
  return plans.find(plan => plan.id === planId) ?? plans[0];
}

/**
 * Current plan limits, unchanged: Flow is the plan's Flow pool size and
 * TikTok follows the number of business profiles. Business Flow is unlimited
 * in plans.ts (null), represented here as Infinity.
 */
export function slotLimit(planId: PlanId | undefined, platform: AccountSlotPlatform): number {
  const plan = planOf(planId);
  if (platform === 'flow') return plan.flow ?? Number.POSITIVE_INFINITY;
  return plan.profiles;
}

const groupKey = (slot: Pick<AccountSlot, 'platform' | 'businessProfileId'>) =>
  `${slot.platform}:${slot.businessProfileId}`;

/**
 * Returns copies with the invariants every caller may rely on: allowFallback
 * defaults to false, TikTok never falls back, and at most one slot is active
 * per platform per business profile (the first active slot wins).
 */
export function normalizeSlots(slots: readonly AccountSlot[] = []): AccountSlot[] {
  const activeSeen = new Set<string>();
  return slots.map(slot => {
    const key = groupKey(slot);
    const active = slot.active && !activeSeen.has(key);
    if (active) activeSeen.add(key);
    return {
      ...slot,
      active,
      allowFallback: slot.platform === 'flow' ? slot.allowFallback === true : false,
    };
  });
}

const truncate = (value: string, max = 80) => value.length > max ? value.slice(0, max) : value;

// Deterministic, schema-safe legacy ids. Emails/openIds contain characters the
// slot-id schema rightly refuses (@, ., +), so the id is a hash of the legacy
// identity, never the identity itself. Two FNV-1a passes keep collisions
// negligible for a workspace-sized list while staying dependency-free.
export function legacySlotId(platform: AccountSlotPlatform, identity: string): string {
  const input = `${platform}:${identity.toLowerCase()}`;
  const hash = (seed: number) => {
    let value = seed >>> 0;
    for (let i = 0; i < input.length; i++) {
      value ^= input.charCodeAt(i);
      value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value.toString(16).padStart(8, '0');
  };
  return `${platform}-legacy-${hash(0x811c9dc5)}${hash(0x1000193)}`;
}

function legacyFlowSlots(data: LegacySlotSource, businessProfileId: string): AccountSlot[] {
  const accounts = data.flowAccounts ?? [];
  const activeIndex = Math.max(0, accounts.findIndex(account => account.status === 'CONNECTED'));
  return accounts.map((account, index) => ({
    id: legacySlotId('flow', account.email),
    platform: 'flow' as const,
    label: truncate(account.email),
    businessProfileId,
    profileRef: account.sessionId ? `session-${account.sessionId.toLowerCase()}` : undefined,
    accountRef: account.email.toLowerCase(),
    active: index === activeIndex,
    allowFallback: false,
    credits: account.credits,
    creditsReadAt: account.updatedAt,
    createdAt: account.updatedAt,
    updatedAt: account.updatedAt,
    lastErrorCode: account.status === 'REAUTH_REQUIRED'
      ? 'reauth_required'
      : account.status === 'UNAVAILABLE'
        ? 'unavailable'
        : undefined,
  }));
}

function legacyTikTokSlots(data: LegacySlotSource): AccountSlot[] {
  const now = new Date(0).toISOString();
  return (data.profiles ?? [])
    .filter(profile => profile.tiktokAccountId)
    .map(profile => ({
      id: legacySlotId('tiktok', `${profile.id}:${profile.tiktokAccountId}`),
      platform: 'tiktok' as const,
      label: truncate(profile.name ? `TikTok ${profile.name}` : 'TikTok'),
      businessProfileId: profile.id,
      accountRef: truncate(profile.tiktokAccountId!, 254),
      active: true,
      allowFallback: false,
      createdAt: now,
      updatedAt: now,
    }));
}

/**
 * Read migration: workspaces saved before accountSlots existed keep loading.
 * Their Flow pool and per-profile TikTok accounts are presented as slots;
 * nothing is written back by this function and no account is dropped, even
 * when a downgraded plan now allows fewer slots than the workspace holds.
 *
 * Stored slots and legacy sources are merged, not either/or: a Flow account
 * found by a later rescan (flowAccounts) or a newly linked TikTok profile
 * still appears after slots were first saved. A legacy slot the user revoked
 * is recorded in accountSlotTombstones, so it never resurrects, and an
 * intentionally empty stored list ([]) stays empty for tombstoned legacy.
 */
export function slotsOf(data: LegacySlotSource): AccountSlot[] {
  const businessProfileId = data.profiles?.some(profile => profile.id === data.activeProfileId)
    ? data.activeProfileId!
    : data.profiles?.[0]?.id ?? 'main';
  const tombstones = new Set(data.accountSlotTombstones ?? []);
  const legacy = [
    ...legacyFlowSlots(data, businessProfileId),
    ...legacyTikTokSlots(data),
  ].filter(slot => !tombstones.has(slot.id));
  const stored = normalizeSlots(data.accountSlots ?? []);
  const represented = new Set(stored.flatMap(slot => [
    `id:${slot.id}`,
    ...(slot.accountRef ? [`account:${slot.platform}:${slot.businessProfileId}:${slot.accountRef.toLowerCase()}`] : []),
  ]));
  const merged = [...stored, ...legacy.filter(slot =>
    !represented.has(`id:${slot.id}`) &&
    !(slot.accountRef && represented.has(
      `account:${slot.platform}:${slot.businessProfileId}:${slot.accountRef.toLowerCase()}`)))];
  return normalizeSlots(merged);
}

/** Legacy identities present in the source data, for tombstone bookkeeping. */
export function legacySlotIds(data: LegacySlotSource): Set<string> {
  const businessProfileId = data.profiles?.some(profile => profile.id === data.activeProfileId)
    ? data.activeProfileId!
    : data.profiles?.[0]?.id ?? 'main';
  return new Set([
    ...legacyFlowSlots(data, businessProfileId),
    ...legacyTikTokSlots(data),
  ].map(slot => slot.id));
}

export function activeSlot(
  slots: readonly AccountSlot[],
  platform: AccountSlotPlatform,
  businessProfileId: string,
): AccountSlot | undefined {
  return normalizeSlots(slots).find(slot =>
    slot.platform === platform && slot.businessProfileId === businessProfileId && slot.active);
}

export function addSlot(
  slots: readonly AccountSlot[],
  slot: AccountSlot,
  planId: PlanId | undefined,
): SlotResult {
  const current = normalizeSlots(slots);
  const candidate = normalizeSlots([slot])[0];
  if (current.some(item => item.id === candidate.id)) return { ok: false, code: 'duplicate_slot' };
  if (candidate.accountRef && current.some(item =>
    item.platform === candidate.platform &&
    item.businessProfileId === candidate.businessProfileId &&
    item.accountRef?.toLowerCase() === candidate.accountRef!.toLowerCase())) {
    return { ok: false, code: 'duplicate_account' };
  }
  if (candidate.platform === 'tiktok' && current.some(item =>
    item.platform === 'tiktok' && item.businessProfileId === candidate.businessProfileId)) {
    return { ok: false, code: 'tiktok_profile_occupied' };
  }
  const used = current.filter(item => item.platform === candidate.platform).length;
  if (used >= slotLimit(planId, candidate.platform)) return { ok: false, code: 'slot_limit' };
  return { ok: true, slots: normalizeSlots([...current, candidate]) };
}

/**
 * Activating a slot deactivates every other slot in its platform/profile
 * group. When a plan downgrade left more slots of a platform than the plan
 * allows, activation is refused until the user explicitly chooses which
 * slots are retained (`retainSlotIds`, including the target, at most the
 * plan limit); non-retained slots stay visible but cannot be activated.
 */
export function activateSlot(
  slots: readonly AccountSlot[],
  id: string,
  now = new Date().toISOString(),
  planId?: PlanId,
  retainSlotIds?: readonly string[],
): SlotResult {
  const current = normalizeSlots(slots);
  const target = current.find(slot => slot.id === id);
  if (!target) return { ok: false, code: 'slot_not_found' };
  const limit = slotLimit(planId, target.platform);
  const platformSlots = current.filter(slot => slot.platform === target.platform);
  let retained: Set<string> | undefined;
  if (planId && platformSlots.length > limit) {
    if (target.planRetained === false && !retainSlotIds?.includes(id)) {
      return { ok: false, code: 'slot_limit_downgrade' };
    }
    if (retainSlotIds) {
      retained = new Set(retainSlotIds);
      if (!retained.has(id) || retained.size > limit ||
        [...retained].some(retainedId => !platformSlots.some(slot => slot.id === retainedId))) {
        return { ok: false, code: 'slot_limit_downgrade' };
      }
    } else if (target.planRetained !== true) {
      // No explicit retention choice yet: the user must pick which slots
      // stay usable instead of silently keeping every pre-downgrade slot.
      return { ok: false, code: 'slot_limit_downgrade' };
    }
  }
  return {
    ok: true,
    slots: current.map(slot => {
      const withRetention = retained && slot.platform === target.platform
        ? { ...slot, planRetained: retained.has(slot.id) }
        : slot;
      return slot.platform === target.platform && slot.businessProfileId === target.businessProfileId
        ? { ...withRetention, active: slot.id === id, updatedAt: slot.id === id ? now : slot.updatedAt }
        : withRetention;
    }),
  };
}

export function removeSlot(slots: readonly AccountSlot[], id: string): SlotResult {
  const current = normalizeSlots(slots);
  if (!current.some(slot => slot.id === id)) return { ok: false, code: 'slot_not_found' };
  return { ok: true, slots: current.filter(slot => slot.id !== id) };
}

export type FlowSlotChoice =
  | { ok: true; slot: AccountSlot; usedFallback: boolean }
  | { ok: false; code: 'no_active_flow_slot' | 'active_flow_slot_insufficient'; slot?: AccountSlot; neededCredits: number };

/**
 * The locked default is "active account only". Another Flow slot may be used
 * only when the active slot's allowFallback was explicitly enabled by the
 * user, and the caller must record the returned slot as the account used.
 * Balances are supplied by the caller from a live read; unknown balances do
 * not qualify a fallback slot.
 */
export function chooseFlowSlot(
  slots: readonly AccountSlot[],
  businessProfileId: string,
  neededCredits: number,
  liveCredits: Readonly<Record<string, number | null | undefined>>,
): FlowSlotChoice {
  const current = normalizeSlots(slots).filter(slot =>
    slot.platform === 'flow' && slot.businessProfileId === businessProfileId);
  const active = current.find(slot => slot.active);
  if (!active) return { ok: false, code: 'no_active_flow_slot', neededCredits };
  const activeCredits = liveCredits[active.id];
  if (typeof activeCredits === 'number' && activeCredits >= neededCredits) {
    return { ok: true, slot: active, usedFallback: false };
  }
  if (active.allowFallback) {
    const fallback = current.find(slot => slot.id !== active.id &&
      typeof liveCredits[slot.id] === 'number' && liveCredits[slot.id]! >= neededCredits);
    if (fallback) return { ok: true, slot: fallback, usedFallback: true };
  }
  return { ok: false, code: 'active_flow_slot_insufficient', slot: active, neededCredits };
}

/** Schema-level invariants for a stored slot list. Returns issue messages. */
export function slotIssues(slots: readonly AccountSlot[] = []): string[] {
  const issues: string[] = [];
  if (new Set(slots.map(slot => slot.id)).size !== slots.length) issues.push('Slot akun duplikat.');
  const accounts = slots
    .filter(slot => slot.accountRef)
    .map(slot => `${groupKey(slot)}:${slot.accountRef!.toLowerCase()}`);
  if (new Set(accounts).size !== accounts.length) issues.push('Akun slot duplikat.');
  const activeGroups = slots.filter(slot => slot.active).map(groupKey);
  if (new Set(activeGroups).size !== activeGroups.length) {
    issues.push('Lebih dari satu slot aktif per platform dan profil bisnis.');
  }
  return issues;
}
