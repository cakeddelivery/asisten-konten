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
  // The plan/limit the retention choice was made under. A choice stamped for
  // another plan (or another limit) is stale after a further downgrade and
  // must not be honoured: the user chooses again explicitly. Absent on slots
  // saved before stamping existed, which also counts as no valid choice.
  planRetainedPlan: z.enum(plans.map(plan => plan.id) as [PlanId, ...PlanId[]]).optional(),
  planRetainedLimit: z.number().int().min(0).max(500).optional(),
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
  plan?: PlanId;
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
 * Whether a slot's retention choice is valid for the plan in force now.
 * The choice is stamped with the plan and limit it was made under; after a
 * further plan change (staged downgrade, or a limit change) the old stamp
 * no longer matches and the choice is void until the user picks again.
 * Callers that gate rendering/activation on retention must use this, not
 * the bare planRetained flag.
 */
export function retentionValid(
  slot: Pick<AccountSlot, 'platform' | 'planRetained' | 'planRetainedPlan' | 'planRetainedLimit'>,
  planId: PlanId | undefined,
): boolean {
  if (!planId || slot.planRetained !== true) return false;
  return slot.planRetainedPlan === planId &&
    slot.planRetainedLimit === slotLimit(planId, slot.platform);
}

/**
 * Copies with stale retention choices cleared for the plan in force: when a
 * platform holds more slots than the plan allows and the retained set was
 * not chosen under exactly this plan/limit (or retains more than the limit),
 * every choice for that platform is void. Within the limit retention is
 * irrelevant and left untouched. This makes the bare planRetained flag safe
 * for existing readers (queue constraint) once slots pass through here.
 */
export function withValidRetention(
  slots: readonly AccountSlot[],
  planId: PlanId | undefined,
): AccountSlot[] {
  if (!planId) return [...slots];
  return accountSlotPlatforms.reduce<AccountSlot[]>((current, platform) => {
    const platformSlots = current.filter(slot => slot.platform === platform);
    const limit = slotLimit(planId, platform);
    if (platformSlots.length <= limit) return current;
    const retained = platformSlots.filter(slot => retentionValid(slot, planId));
    if (retained.length === 0 || retained.length > limit) {
      // No choice valid under this plan/limit (staged downgrade, mixed stale
      // stamps, or too many retained): every choice is void until the user
      // picks again explicitly.
      return current.map(slot => slot.platform === platform
        ? { ...slot, planRetained: undefined, planRetainedPlan: undefined, planRetainedLimit: undefined }
        : slot);
    }
    // A valid retained set stands, but a stale stamp beside it (retained
    // under another plan/limit) must not keep reading as retained in the UI
    // or queue: clear only the invalid stamps.
    return current.map(slot => slot.platform === platform &&
      slot.planRetained !== undefined && !retentionValid(slot, planId)
      ? { ...slot, planRetained: undefined, planRetainedPlan: undefined, planRetainedLimit: undefined }
      : slot);
  }, [...slots]);
}

/**
 * Returns copies with the invariants every caller may rely on: allowFallback
 * defaults to false, TikTok never falls back, and at most one slot is active
 * per platform per business profile (the first active slot wins).
 */
export function normalizeSlots(slots: readonly AccountSlot[] = []): AccountSlot[] {
  const activeSeen = new Set<string>();
  const activeAccounts = new Set<string>();
  return slots.map(slot => {
    const key = groupKey(slot);
    // The same detected account may not be active in two business profiles
    // at once: without an explicit product decision the first active slot
    // wins and later duplicates are shown inactive, never silently active.
    const accountKey = slot.accountRef ? `${slot.platform}:${slot.accountRef.toLowerCase()}` : undefined;
    const active = slot.active && !activeSeen.has(key) &&
      !(accountKey && activeAccounts.has(accountKey));
    if (active) {
      activeSeen.add(key);
      if (accountKey) activeAccounts.add(accountKey);
    }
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
function hashIdentity(input: string): string {
  const hash = (seed: number) => {
    let value = seed >>> 0;
    for (let i = 0; i < input.length; i++) {
      value ^= input.charCodeAt(i);
      value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value.toString(16).padStart(8, '0');
  };
  return `${hash(0x811c9dc5)}${hash(0x1000193)}`;
}

export function legacySlotId(platform: AccountSlotPlatform, identity: string): string {
  return `${platform}-legacy-${hashIdentity(`${platform}:${identity.toLowerCase()}`)}`;
}

/**
 * Tombstone for a revoked account identity, independent of the slot id it
 * happened to have. Flow legacy slots are presented under whichever business
 * profile is active, so the Flow tombstone keys on platform+accountRef only;
 * TikTok legacy slots are per business profile, so theirs keys on
 * platform+businessProfileId+accountRef. Hashed because tombstones must stay
 * schema-safe (no @/. from an email) and must never carry a session value.
 */
export function revokedAccountTombstone(
  platform: AccountSlotPlatform,
  businessProfileId: string,
  accountRef: string,
): string {
  const identity = platform === 'flow'
    ? `flow:${accountRef.toLowerCase()}`
    : `tiktok:${businessProfileId}:${accountRef.toLowerCase()}`;
  return `revoked:${platform}:${hashIdentity(identity)}`;
}

/**
 * Every tombstone removing this slot must record, so the account cannot
 * resurrect as a legacy slot afterwards: the slot's own id, the legacy id
 * its account would be presented under, and the identity tombstone. This
 * applies to bound slots too, not only slots that started life as legacy.
 */
export function slotTombstonesFor(
  slot: Pick<AccountSlot, 'id' | 'platform' | 'businessProfileId' | 'accountRef'>,
): string[] {
  const tombstones = [slot.id];
  if (slot.accountRef) {
    tombstones.push(slot.platform === 'flow'
      ? legacySlotId('flow', slot.accountRef)
      : legacySlotId('tiktok', `${slot.businessProfileId}:${slot.accountRef}`));
    tombstones.push(revokedAccountTombstone(slot.platform, slot.businessProfileId, slot.accountRef));
  }
  return [...new Set(tombstones)];
}

/**
 * Whether this account identity was revoked (tombstoned). The one check
 * every side path must use before aiming work at an account again:
 * dashboard auto-link, PATCH /api/profiles {link}, profile switch, slot
 * activation, and whole-workspace saves. Explicit re-bind through the slot
 * API is the only deliberate way back; it clears the tombstone (see
 * clearRevokedTombstones). Flow tombstones ignore the business profile
 * (the pool is workspace-wide); TikTok tombstones are per business profile.
 *
 * Interface for the connector/legacy-pool path (flag off): the server can
 * test a candidate pool account with isRevokedAccount(tombstones, 'flow',
 * profileId, email) before handing work out, or ship the tombstone list to
 * the connector, which recomputes revokedAccountTombstone('flow', '', email)
 * (deterministic FNV-1a hash, no secret) and excludes matches from its
 * local pool. Tombstones never contain the account itself.
 */
export function isRevokedAccount(
  tombstones: readonly string[] | undefined,
  platform: AccountSlotPlatform,
  businessProfileId: string,
  accountRef: string | undefined,
): boolean {
  if (!accountRef || !tombstones?.length) return false;
  return tombstones.includes(revokedAccountTombstone(platform, businessProfileId, accountRef));
}

/**
 * Tombstones left after an explicit re-bind of this account (deliberate
 * act). TikTok revocation is account-wide, so re-binding must clear the
 * tombstone recorded under EVERY business profile, not only the slot's
 * own: otherwise re-binding the same account in another profile stays
 * refused by the first profile's tombstone with no visible way out.
 * Callers pass every known business profile id; the slot's own profile
 * is always included.
 */
export function clearRevokedTombstones(
  tombstones: readonly string[] | undefined,
  platform: AccountSlotPlatform,
  businessProfileId: string,
  accountRef: string,
  businessProfileIds: readonly string[] = [],
): string[] {
  const profiles = [...new Set([businessProfileId, ...businessProfileIds])];
  const drop = new Set<string>();
  for (const profileId of profiles) {
    drop.add(revokedAccountTombstone(platform, profileId, accountRef));
    drop.add(platform === 'flow'
      ? legacySlotId('flow', accountRef)
      : legacySlotId('tiktok', `${profileId}:${accountRef}`));
  }
  return (tombstones ?? []).filter(item => !drop.has(item));
}

/**
 * Snapshot taken when a bind is verified, so a revocation that commits
 * between verification and the workspace update wins over the bind —
 * including a RE-revoke over a tombstone that already existed at
 * verification (the tombstone string alone cannot tell old from new, but
 * the bound slot that was revoked disappears). A tombstone already
 * present at verification with its slot still present is the deliberate
 * re-bind case and does not race.
 */
export type BindSnapshot = {
  tombstones: ReadonlySet<string>;
  boundSlots: readonly { id: string; platform: AccountSlotPlatform;
    accountRef?: string }[];
};
export function bindSnapshot(
  slots: readonly AccountSlot[],
  tombstones: readonly string[] | undefined,
): BindSnapshot {
  return {
    tombstones: new Set(tombstones ?? []),
    boundSlots: slots.filter(slot => slot.accountRef)
      .map(slot => ({ id: slot.id, platform: slot.platform,
        accountRef: slot.accountRef })),
  };
}
export function bindRevocationRace(
  snapshot: BindSnapshot | undefined,
  currentSlots: readonly AccountSlot[],
  currentTombstones: readonly string[] | undefined,
  platform: AccountSlotPlatform,
  accountRef: string,
  businessProfileIds: readonly string[],
): boolean {
  if (!snapshot) return false;
  const relevant = businessProfileIds.flatMap(profileId => [
    revokedAccountTombstone(platform, profileId, accountRef),
    platform === 'flow'
      ? legacySlotId('flow', accountRef)
      : legacySlotId('tiktok', `${profileId}:${accountRef}`),
  ]);
  if (relevant.some(item => (currentTombstones ?? []).includes(item) &&
      !snapshot.tombstones.has(item))) {
    return true;
  }
  const sameAccount = (ref?: string) =>
    !!ref && ref.toLowerCase() === accountRef.toLowerCase();
  return snapshot.boundSlots.some(before =>
    before.platform === platform && sameAccount(before.accountRef) &&
    !currentSlots.some(now => now.id === before.id &&
      now.platform === platform && sameAccount(now.accountRef)));
}

/**
 * Per-profile TikTok target state markers, stored beside the tombstones
 * (server-owned, same schema-safe shape):
 * - hold: the active TikTok slot was revoked/deactivated, so posting for
 *   this profile parks with a visible reason until a bound slot is
 *   activated again. It must never silently fall back to the draft/global
 *   account the user stopped choosing.
 * - legacy-chosen: the user explicitly chose to return to the legacy
 *   draft/global target (the emergency/rollback path, also while the
 *   slot flag is off). Only that explicit act re-aims posting at the
 *   old account; a revoked legacy account still refuses.
 */
export const tiktokTargetHoldMarker = (businessProfileId: string) =>
  `tiktok-target-held:${businessProfileId}`;
export const tiktokLegacyChosenMarker = (businessProfileId: string) =>
  `tiktok-legacy-chosen:${businessProfileId}`;
/** Markers after an explicit target decision for one business profile. */
export function withTikTokTargetDecision(
  tombstones: readonly string[] | undefined,
  businessProfileId: string,
  decision: 'hold' | 'legacy' | 'slot',
): string[] {
  const kept = (tombstones ?? []).filter(item =>
    item !== tiktokTargetHoldMarker(businessProfileId) &&
    item !== tiktokLegacyChosenMarker(businessProfileId));
  if (decision === 'hold') kept.push(tiktokTargetHoldMarker(businessProfileId));
  if (decision === 'legacy') kept.push(tiktokLegacyChosenMarker(businessProfileId));
  return kept;
}

/**
 * The authoritative revoked-account list for a connector claim/report
 * answer, derived from the production workspace tombstones. Hash-only: an
 * entry never carries the account itself (the tombstone list does not hold
 * it), so no plaintext email/openId of a revoked account is sent. The
 * connector recomputes revokedAccountTombstone for each account it holds
 * locally and excludes matches (connector/account-pick.mjs, same FNV-1a).
 * A TikTok tombstone hash mixes in the business profile, which the stored
 * tombstone does not retain, so the workspace's profile ids ride along and
 * the connector tries each one against the username it holds. Slot-id and
 * legacy-id tombstones are not account identities and are not sent.
 */
export type ExcludedAccountEntry = {
  platform: AccountSlotPlatform;
  tombstone: string;
  businessProfileIds?: string[];
};
export function excludedAccountsFromTombstones(
  tombstones: readonly string[] | undefined,
  businessProfileIds: readonly string[] = [],
): ExcludedAccountEntry[] {
  const profiles = [...new Set(businessProfileIds
    .filter(id => /^[a-z0-9][a-z0-9-]{0,39}$/.test(id)))].slice(0, 50);
  const seen = new Set<string>();
  const out: ExcludedAccountEntry[] = [];
  for (const tombstone of tombstones ?? []) {
    const match = /^revoked:(flow|tiktok):[0-9a-f]{16}$/.exec(tombstone);
    if (!match || seen.has(tombstone)) continue;
    seen.add(tombstone);
    const platform = match[1] as AccountSlotPlatform;
    out.push({ platform, tombstone,
      ...(platform === 'tiktok' && profiles.length
        ? { businessProfileIds: profiles } : {}) });
  }
  return out;
}

/**
 * The TikTok account a draft's finished video must be posted to, decided by
 * the draft business profile's ACTIVE TikTok slot in the stored workspace
 * slots — not by the account the draft was made for, and not by the global
 * active account. Only stored slots count here: a legacy profile link is
 * not a slot decision.
 * Fail-closed states (never silently re-aimed at the draft/global account):
 * - active slot bound but revoked: `tiktok_slot_revoked`;
 * - active slot empty, a bound slot deactivated, or the hold marker left
 *   by revoking/deactivating the active slot: `tiktok_no_active_slot`
 *   until a bound slot is activated or the user explicitly chooses the
 *   legacy target again (legacy-chosen marker);
 * - no usable slot and the legacy target itself revoked (any profile):
 *   `tiktok_slot_revoked`.
 * Legacy stands only when no slot decision was ever made for the profile
 * (an empty slot that was never activated does not park posting), or the
 * user explicitly chose it back. This holds with the slot flag off too:
 * a slot decision already made keeps controlling the target, and the
 * emergency revoke/legacy path in the API/UI stays available flag-off.
 */
export type TikTokDeliverTarget =
  | { ok: true; accountRef: string | undefined; via: 'slot' | 'legacy' }
  | { ok: false; code: 'tiktok_slot_revoked' | 'tiktok_no_active_slot' };
export function resolveTikTokDeliverTarget(input: {
  accountSlots?: readonly AccountSlot[];
  accountSlotTombstones?: readonly string[];
  businessProfileId: string;
  businessProfileIds?: readonly string[];
  draftAccountRef?: string;
  globalAccountRef?: string;
}): TikTokDeliverTarget {
  const tombstones = input.accountSlotTombstones;
  const profiles = [...new Set([input.businessProfileId,
    ...(input.businessProfileIds ?? [])])];
  // Revoking a TikTok account is account-wide, not per business profile:
  // cleanup parks drafts and revokes direct jobs of EVERY profile, so a
  // tombstone recorded under another profile also refuses this profile's
  // active slot and legacy target. One semantics everywhere.
  const revokedAnywhere = (accountRef: string) => profiles.some(profileId =>
    isRevokedAccount(tombstones, 'tiktok', profileId, accountRef));
  const stored = normalizeSlots(input.accountSlots ?? []).filter(slot =>
    slot.platform === 'tiktok' &&
    slot.businessProfileId === input.businessProfileId);
  const active = stored.find(slot => slot.active);
  if (active?.accountRef) {
    return revokedAnywhere(active.accountRef)
      ? { ok: false, code: 'tiktok_slot_revoked' }
      : { ok: true, accountRef: active.accountRef, via: 'slot' };
  }
  if (active) return { ok: false, code: 'tiktok_no_active_slot' };
  const legacy = input.draftAccountRef ?? input.globalAccountRef;
  const legacyChosen = (tombstones ?? []).includes(
    tiktokLegacyChosenMarker(input.businessProfileId));
  if (!legacyChosen) {
    // A bound slot that is not active was deactivated (or lost activation
    // to the same account in another profile): posting parks instead of
    // returning to the old account. The hold marker covers the slot that
    // was revoked/deleted outright, when no slot row remains to see.
    if (stored.some(slot => slot.accountRef) ||
      (tombstones ?? []).includes(tiktokTargetHoldMarker(input.businessProfileId))) {
      return { ok: false, code: 'tiktok_no_active_slot' };
    }
  }
  if (legacy && revokedAnywhere(legacy)) {
    return { ok: false, code: 'tiktok_slot_revoked' };
  }
  return { ok: true, accountRef: legacy, via: 'legacy' };
}

/** The active stored TikTok slot account of a business profile, if any. */
export function activeTikTokSlotAccount(
  accountSlots: readonly AccountSlot[] | undefined,
  tombstones: readonly string[] | undefined,
  businessProfileId: string,
  businessProfileIds?: readonly string[],
): string | undefined {
  const target = resolveTikTokDeliverTarget({
    accountSlots, accountSlotTombstones: tombstones, businessProfileId,
    businessProfileIds });
  return target.ok && target.via === 'slot' ? target.accountRef : undefined;
}

/** Slots whose business profile no longer exists: shown, never activated/bound. */
export function orphanSlotIds(
  slots: readonly AccountSlot[],
  businessProfileIds: readonly string[],
): Set<string> {
  const known = new Set(businessProfileIds);
  return new Set(slots.filter(slot => !known.has(slot.businessProfileId)).map(slot => slot.id));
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
export function slotsOf(data: LegacySlotSource, planId: PlanId | undefined = data.plan): AccountSlot[] {
  const businessProfileId = data.profiles?.some(profile => profile.id === data.activeProfileId)
    ? data.activeProfileId!
    : data.profiles?.[0]?.id ?? 'main';
  const tombstones = new Set(data.accountSlotTombstones ?? []);
  const stored = normalizeSlots(data.accountSlots ?? []);
  // A legacy account the user revoked stays revoked even when it was bound
  // into a regular slot first: tombstones key on the account identity
  // (platform, profile for TikTok, accountRef), not only on the legacy id.
  // An explicit later re-bind creates a stored slot, which is not filtered
  // here, so re-binding remains possible as a deliberate act.
  const legacy = [
    ...legacyFlowSlots(data, businessProfileId),
    ...legacyTikTokSlots(data),
  ].filter(slot => !tombstones.has(slot.id) &&
    !(slot.accountRef && tombstones.has(
      revokedAccountTombstone(slot.platform, slot.businessProfileId, slot.accountRef))));
  // A newly appearing legacy account never becomes active over the user's
  // stored choice: legacy slots start active only on first migration, when
  // no stored slot exists yet for that platform/profile group. If the user
  // deactivated every stored slot, a rescan must not switch one back on.
  const storedGroups = new Set(stored.map(groupKey));
  const legacyAdjusted = legacy.map(slot =>
    storedGroups.has(groupKey(slot)) ? { ...slot, active: false } : slot);
  // The same account represented by a stored slot in another business
  // profile is not duplicated as a legacy slot here.
  const represented = new Set(stored.flatMap(slot => [
    `id:${slot.id}`,
    ...(slot.accountRef ? [`account:${slot.platform}:${slot.accountRef.toLowerCase()}`] : []),
  ]));
  const merged = [...stored, ...legacyAdjusted.filter(slot =>
    !represented.has(`id:${slot.id}`) &&
    !(slot.accountRef && represented.has(
      `account:${slot.platform}:${slot.accountRef.toLowerCase()}`)))];
  return normalizeSlots(withValidRetention(merged, planId));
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
  // One detected account, one slot per platform across all business
  // profiles: duplicating it into another profile needs an explicit product
  // decision that does not exist yet, so it is refused, not silently active.
  if (candidate.accountRef && current.some(item =>
    item.platform === candidate.platform &&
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
/**
 * Applies an explicit downgrade-retention choice: exactly `retainSlotIds`
 * (at most the current plan limit, all of one platform) stay usable, stamped
 * with the plan/limit chosen under so a later plan change voids the choice.
 */
export function applyRetention(
  slots: readonly AccountSlot[],
  platform: AccountSlotPlatform,
  retainSlotIds: readonly string[],
  planId: PlanId,
): SlotResult {
  const current = normalizeSlots(slots);
  const limit = slotLimit(planId, platform);
  const platformSlots = current.filter(slot => slot.platform === platform);
  const retained = new Set(retainSlotIds);
  if (retained.size === 0 || retained.size > limit ||
    [...retained].some(retainedId => !platformSlots.some(slot => slot.id === retainedId))) {
    return { ok: false, code: 'slot_limit_downgrade' };
  }
  return {
    ok: true,
    slots: current.map(slot => slot.platform === platform
      ? {
          ...slot,
          planRetained: retained.has(slot.id),
          planRetainedPlan: planId,
          planRetainedLimit: Number.isFinite(limit) ? limit : undefined,
          // A slot that stops being retained also stops being active, so it
          // cannot keep rendering on an old activation.
          active: retained.has(slot.id) ? slot.active : false,
        }
      : slot),
  };
}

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
  let base = current;
  if (planId && platformSlots.length <= limit) {
    // Back within the limit the old retention choice is moot; clear it so a
    // later downgrade starts from an explicit choice, not a revived one.
    base = current.map(slot => slot.platform === target.platform
      ? { ...slot, planRetained: undefined, planRetainedPlan: undefined, planRetainedLimit: undefined }
      : slot);
  }
  if (planId && platformSlots.length > limit) {
    if (retainSlotIds) {
      if (!retainSlotIds.includes(id)) return { ok: false, code: 'slot_limit_downgrade' };
      const applied = applyRetention(current, target.platform, retainSlotIds, planId);
      if (!applied.ok) return applied;
      base = applied.slots;
    } else if (!retentionValid(target, planId)) {
      // No retention choice valid for the plan in force now: either none was
      // made, or it was made under an earlier plan (staged downgrade) and is
      // stale. The user must pick explicitly instead of silently keeping
      // every pre-downgrade slot or reviving the old choice.
      return { ok: false, code: 'slot_limit_downgrade' };
    }
  }
  return {
    ok: true,
    slots: base.map(slot =>
      slot.platform === target.platform && slot.businessProfileId === target.businessProfileId
        ? { ...slot, active: slot.id === id, updatedAt: slot.id === id ? now : slot.updatedAt }
        : slot),
  };
}

export function removeSlot(slots: readonly AccountSlot[], id: string): SlotResult {
  const current = normalizeSlots(slots);
  if (!current.some(slot => slot.id === id)) return { ok: false, code: 'slot_not_found' };
  return { ok: true, slots: current.filter(slot => slot.id !== id) };
}

/**
 * Legacy workspace sources that can still drive production behind a slot's
 * back: the Flow pool (flowAccounts), a business profile's TikTok link, and
 * drafts already aimed at a TikTok account. Revoking a slot must clean these
 * too, not only the slot metadata, or the flag-off pool / old posting target
 * keeps using the revoked account.
 */
export type RevocableWorkspace = {
  flowAccounts?: { email: string }[];
  profiles?: { id: string; tiktokAccountId?: string }[];
  drafts?: {
    tiktokAccountId?: string; profileId?: string;
    scheduledAt?: string; automatedAt?: number;
  }[];
  productionProfiles?: { accountId: string; enabled: boolean }[];
};

export type RevokeCleanup = {
  flowAccountsRemoved: number;
  profilesUnlinked: number;
  draftsParked: number;
  productionProfilesDisabled: number;
};

/**
 * Returns a copy of the workspace with the revoked slot's legacy sources
 * cleaned, plus what was cleaned so the UI can say it plainly:
 * - Flow: the account leaves flowAccounts, so the legacy pool cannot pick it
 *   again (a later connector rescan may re-list it there; the tombstone then
 *   keeps it out of the slot list, and the rescan itself is connector-side).
 * - TikTok: every business profile's link to this account is removed,
 *   production/autopilot settings for it are disabled, and drafts of any
 *   profile aimed at this account are parked — target,
 *   schedule, and autopilot stamp cleared together. Clearing only the target
 *   would silently adopt the draft onto another account at render/post time;
 *   parking stops it until the user aims and schedules it again. Drafts
 *   aimed at other accounts are untouched.
 * This never logs the account out of the connector Chrome profile: that
 * session stays until the user signs out on the connector screen.
 */
export function cleanLegacySourcesForRevokedSlot<T extends RevocableWorkspace>(
  data: T,
  slot: Pick<AccountSlot, 'platform' | 'businessProfileId' | 'accountRef'>,
): { data: T; cleanup: RevokeCleanup } {
  const cleanup: RevokeCleanup = { flowAccountsRemoved: 0, profilesUnlinked: 0, draftsParked: 0, productionProfilesDisabled: 0 };
  if (!slot.accountRef) return { data, cleanup };
  const accountRef = slot.accountRef;
  let next = data;
  if (slot.platform === 'flow' && data.flowAccounts?.length) {
    const kept = data.flowAccounts.filter(
      account => account.email.toLowerCase() !== accountRef.toLowerCase());
    cleanup.flowAccountsRemoved = data.flowAccounts.length - kept.length;
    if (cleanup.flowAccountsRemoved) next = { ...next, flowAccounts: kept };
  }
  if (slot.platform === 'tiktok') {
    if (data.profiles?.length) {
      const profiles = data.profiles.map(profile => {
        // Every profile linked to this account, not only the slot's own:
        // another profile must not keep aiming new content at it.
        if (profile.tiktokAccountId !== accountRef) return profile;
        cleanup.profilesUnlinked++;
        const copy = { ...profile };
        delete copy.tiktokAccountId;
        return copy;
      });
      if (cleanup.profilesUnlinked) next = { ...next, profiles };
    }
    if (data.drafts?.length) {
      const drafts = data.drafts.map(draft => {
        // Drafts of ANY profile aimed at this account park, not only the
        // slot's profile: the account was revoked, full stop.
        if (draft.tiktokAccountId !== accountRef) return draft;
        cleanup.draftsParked++;
        const copy = { ...draft };
        delete copy.tiktokAccountId;
        delete copy.scheduledAt;
        delete copy.automatedAt;
        return copy;
      });
      if (cleanup.draftsParked) next = { ...next, drafts };
    }
    if (data.productionProfiles?.length) {
      // Autopilot/production settings for the revoked account stop too, or
      // the scheduler would keep creating work aimed at it.
      const productionProfiles = data.productionProfiles.map(item => {
        if (item.accountId !== accountRef || !item.enabled) return item;
        cleanup.productionProfilesDisabled++;
        return { ...item, enabled: false };
      });
      if (cleanup.productionProfilesDisabled) next = { ...next, productionProfiles };
    }
  }
  return { data: next, cleanup };
}

/**
 * Keeps a business profile's legacy TikTok link in step with its active
 * TikTok slot, so new content for that profile is aimed at the account the
 * user activated (the scheduler reads the profile link). Drafts already
 * made keep their stored target field, but deliver/scheduler resolve the
 * posting account through the active slot, so an unposted draft of this
 * profile is posted to the slot account, not the account it was made for;
 * a post already enqueued keeps its account unless that account is
 * revoked, which parks it in review. `accountRef: undefined` clears the
 * link (slot deactivated, or an empty slot activated). Profiles must already
 * be materialised by the caller; an absent profile list is left alone.
 */
export function syncTikTokProfileLink<T extends RevocableWorkspace>(
  data: T,
  businessProfileId: string,
  accountRef: string | undefined,
): T {
  if (!data.profiles?.some(profile => profile.id === businessProfileId)) return data;
  return {
    ...data,
    profiles: data.profiles.map(profile => {
      if (profile.id !== businessProfileId) return profile;
      if (accountRef) return { ...profile, tiktokAccountId: accountRef };
      if (!profile.tiktokAccountId) return profile;
      const copy = { ...profile };
      delete copy.tiktokAccountId;
      return copy;
    }),
  };
}

export type FlowSlotChoice =
  | { ok: true; slot: AccountSlot; usedFallback: boolean }
  | { ok: false; code: 'no_active_flow_slot' | 'active_flow_slot_insufficient' | 'active_flow_slot_not_retained'; slot?: AccountSlot; neededCredits: number };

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
  // When the workspace is over the current plan's Flow limit, pass the plan
  // and the platform-wide slot count: only slots retained under exactly
  // this plan may render, as the active slot or as fallback.
  retention?: { planId: PlanId; platformSlotCount: number },
): FlowSlotChoice {
  const current = normalizeSlots(slots).filter(slot =>
    slot.platform === 'flow' && slot.businessProfileId === businessProfileId);
  const active = current.find(slot => slot.active);
  if (!active) return { ok: false, code: 'no_active_flow_slot', neededCredits };
  const overLimit = retention !== undefined &&
    retention.platformSlotCount > slotLimit(retention.planId, 'flow');
  const usable = (slot: AccountSlot) => overLimit
    ? retentionValid(slot, retention!.planId)
    : slot.planRetained !== false;
  if (overLimit && !usable(active)) {
    return { ok: false, code: 'active_flow_slot_not_retained', slot: active, neededCredits };
  }
  const activeCredits = liveCredits[active.id];
  if (typeof activeCredits === 'number' && activeCredits >= neededCredits) {
    return { ok: true, slot: active, usedFallback: false };
  }
  if (active.allowFallback) {
    // A non-retained slot is never a fallback, however rich it is.
    const fallback = current.find(slot => slot.id !== active.id && usable(slot) &&
      // Fallback is same-machine only: the active balance can only be
      // proven insufficient live on the machine that holds both accounts.
      // A fallback bound to another machine never qualifies.
      !(active.machine && slot.machine && active.machine !== slot.machine) &&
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

/**
 * Server-owned workspace fields a whole-workspace save (PUT) must never take
 * from the client: slot metadata, revocation tombstones, and the plan. Slot
 * changes go through the gated account-slots API, where binding is verified
 * against fresh detection and plan limits/retention are enforced; the plan
 * comes from the account record. A client copy that differs (stale tab or
 * forged accountRef/machine/profileRef/credits/planRetained) is ignored and
 * replaced with the stored/server value, so an ordinary dashboard save that
 * does not touch slots keeps working instead of failing.
 */
export type SlotGuardedWorkspace<F = unknown> = {
  plan?: PlanId;
  accountSlots?: AccountSlot[];
  accountSlotTombstones?: string[];
  flowAccounts?: F;
  profiles?: { id: string; tiktokAccountId?: string }[];
  drafts?: {
    tiktokAccountId?: string; profileId?: string;
    scheduledAt?: string; automatedAt?: number;
  }[];
};

export function guardWorkspaceSlotFields<T extends SlotGuardedWorkspace>(
  stored: SlotGuardedWorkspace<T['flowAccounts']> | undefined,
  incoming: T,
  serverPlan: PlanId,
  options: { preserveLegacyFlowAccounts?: boolean } = {},
): T {
  // A whole-workspace save must not re-aim work at a revoked account either:
  // profile links and draft targets naming a tombstoned TikTok account are
  // parked/unlinked here (stored tombstones are the authority), and a
  // revoked Flow account cannot re-enter the legacy pool through the save.
  const tombstones = stored?.accountSlotTombstones;
  const profiles = incoming.profiles?.map(profile =>
    isRevokedAccount(tombstones, 'tiktok', profile.id, profile.tiktokAccountId)
      ? { ...profile, tiktokAccountId: undefined }
      : profile);
  const drafts = incoming.drafts?.map(draft =>
    isRevokedAccount(tombstones, 'tiktok', draft.profileId ?? 'main', draft.tiktokAccountId) ||
    // Drafts of another profile aimed at an account revoked for any profile
    // it was linked to: check every known profile id too.
    (incoming.profiles ?? []).some(profile =>
      isRevokedAccount(tombstones, 'tiktok', profile.id, draft.tiktokAccountId))
      ? { ...draft, tiktokAccountId: undefined, scheduledAt: undefined, automatedAt: undefined }
      : draft);
  const flowAccounts = Array.isArray(incoming.flowAccounts)
    ? (incoming.flowAccounts as { email?: unknown }[]).filter(account =>
        !(typeof account?.email === 'string' &&
          isRevokedAccount(tombstones, 'flow', 'main', account.email)))
    : incoming.flowAccounts;
  return {
    ...incoming,
    ...(profiles ? { profiles } : {}),
    ...(drafts ? { drafts } : {}),
    ...(Array.isArray(incoming.flowAccounts) ? { flowAccounts } : {}),
    // Existing workspace: its stored plan stands (client cannot raise it).
    // First save: the account's effective plan is the only source.
    plan: stored?.plan ?? serverPlan,
    accountSlots: stored?.accountSlots,
    accountSlotTombstones: stored?.accountSlotTombstones,
    // Legacy Flow pool entries become legacy slots on read, so while slot
    // control is on they are server-owned too (connector rescan writes them
    // server-side); with the flag off the manual pool edit keeps working.
    ...(options.preserveLegacyFlowAccounts
      ? { flowAccounts: stored?.flowAccounts }
      : {}),
  };
}
