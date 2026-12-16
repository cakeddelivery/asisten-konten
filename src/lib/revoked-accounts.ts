import { createDecipheriv } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  isRevokedAccount, resolveTikTokDeliverTarget, tiktokLegacyChosenMarker,
  tiktokTargetHoldMarker, type AccountSlot,
} from './account-slots';

// The production workspace's slot/tombstone state, read straight from the
// encrypted workspace row. Queue modules (direct posts, deliver) need the
// authoritative revocation list without importing the whole workspace
// schema or the deliver module (which imports them). Reading through a
// caller-supplied connection lets deliver check tombstones INSIDE its
// final BEGIN IMMEDIATE transaction, so a revocation cannot slip between
// the check and the enqueue: either the tombstone is already committed
// and seen here, or its workspace write waits for this transaction and
// the revocation then parks the enqueued post in review.

export type WorkspaceSlotState = {
  accountSlots?: AccountSlot[];
  accountSlotTombstones?: string[];
  businessProfileIds: string[];
  drafts: { id: string; profileId?: string; tiktokAccountId?: string;
    scheduledAt?: string; caption?: string }[];
};

/** Slot state from an open connection, or undefined when unreadable. */
export function readWorkspaceSlotState(db: DatabaseSync): WorkspaceSlotState | undefined {
  try {
    const row = db.prepare('SELECT payload FROM workspace WHERE id=1').get() as
      { payload: Uint8Array } | undefined;
    if (!row?.payload || !process.env.ASKO_STORAGE_KEY) return undefined;
    const bytes = Buffer.from(row.payload);
    const decipher = createDecipheriv('aes-256-gcm',
      Buffer.from(process.env.ASKO_STORAGE_KEY, 'hex'), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const data = JSON.parse(Buffer.concat(
      [decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')) as
      Record<string, unknown>;
    const profiles = Array.isArray(data.profiles) ? data.profiles : [];
    const drafts = Array.isArray(data.drafts) ? data.drafts : [];
    return {
      accountSlots: Array.isArray(data.accountSlots)
        ? data.accountSlots as AccountSlot[] : undefined,
      accountSlotTombstones: Array.isArray(data.accountSlotTombstones)
        ? data.accountSlotTombstones.filter(
            (item): item is string => typeof item === 'string') : undefined,
      businessProfileIds: profiles.flatMap(profile =>
        profile && typeof profile === 'object' &&
        typeof (profile as { id?: unknown }).id === 'string'
          ? [(profile as { id: string }).id] : []),
      drafts: drafts.flatMap(draft => {
        if (!draft || typeof draft !== 'object') return [];
        const item = draft as Record<string, unknown>;
        return typeof item.id === 'string' ? [{
          id: item.id,
          profileId: typeof item.profileId === 'string' ? item.profileId : undefined,
          tiktokAccountId: typeof item.tiktokAccountId === 'string'
            ? item.tiktokAccountId : undefined,
          scheduledAt: typeof item.scheduledAt === 'string'
            ? item.scheduledAt : undefined,
          caption: typeof item.caption === 'string' ? item.caption : undefined,
        }] : [];
      }),
    };
  } catch { return undefined; }
}

/** Slot state on its own short-lived connection (queue guards). */
export function productionSlotState(): WorkspaceSlotState | undefined {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout=3000');
    return readWorkspaceSlotState(db);
  } catch { return undefined; } finally { db?.close(); }
}

/**
 * Whether a TikTok account identity was revoked under ANY business
 * profile (revocation is account-wide: cleanup and direct-job revocation
 * already apply to every profile). Undefined state means "cannot tell":
 * callers that must fail closed decide that themselves.
 */
export function tiktokAccountRevoked(
  state: WorkspaceSlotState | undefined,
  accountRef: string | null | undefined,
): boolean {
  if (!state || !accountRef) return false;
  const profiles = state.businessProfileIds.length
    ? state.businessProfileIds : ['main'];
  return profiles.some(profileId => isRevokedAccount(
    state.accountSlotTombstones, 'tiktok', profileId, accountRef));
}

/** Whether a Flow account identity was revoked (pool-wide tombstone). */
export function flowAccountRevoked(
  state: WorkspaceSlotState | undefined,
  accountRef: string | null | undefined,
): boolean {
  if (!state || !accountRef) return false;
  return isRevokedAccount(state.accountSlotTombstones, 'flow', 'main', accountRef);
}

/**
 * Why posting for this draft currently parks fail-closed, or null when it
 * may post: the profile's TikTok slot was revoked, deactivated, emptied,
 * or deleted without an explicit legacy choice. A post already enqueued
 * keeps its account when the slot merely switched to another bound
 * account; only these held states stop it. Undefined state (workspace
 * unreadable) says nothing here — callers fail closed on their own
 * revoked marker in that case.
 */
export function tiktokTargetHeldForDraft(
  state: WorkspaceSlotState | undefined,
  draftId: string | null | undefined,
): 'tiktok_slot_revoked' | 'tiktok_no_active_slot' | null {
  if (!state || !draftId) return null;
  const draft = state.drafts.find(item => item.id === draftId);
  if (!draft) return null;
  const target = resolveTikTokDeliverTarget({
    accountSlots: state.accountSlots,
    accountSlotTombstones: state.accountSlotTombstones,
    businessProfileId: draft.profileId ?? 'main',
    businessProfileIds: state.businessProfileIds,
    draftAccountRef: draft.tiktokAccountId,
  });
  return target.ok ? null : target.code;
}

/**
 * Held check for a direct job, judged from what was recorded when the job
 * was enqueued (its account and business-profile snapshot), never from
 * whether its draft still exists or which profile the draft sits in now:
 * deleting or moving the draft must not resurrect a held post to the old
 * account. Legacy jobs without a snapshot fall back to their draft's
 * profile while the draft exists; without a valid draft they fail closed
 * whenever any TikTok slot decision (stored slot, hold/legacy marker, or
 * revocation tombstone) exists and the job's account is not the account an
 * active bound slot currently chooses. Undefined state (workspace
 * unreadable) is held: callers must not claim/retry/approve/finish.
 */
export function tiktokTargetHeldForJob(
  state: WorkspaceSlotState | undefined,
  job: {
    account?: string | null; openId?: string | null;
    draftId?: string | null; businessProfileId?: string | null;
  },
): 'tiktok_slot_revoked' | 'tiktok_no_active_slot' | null {
  if (!state) return 'tiktok_no_active_slot';
  const accountRef = job.account ?? job.openId ?? undefined;
  if (tiktokAccountRevoked(state, accountRef) ||
      tiktokAccountRevoked(state, job.openId)) {
    return 'tiktok_slot_revoked';
  }
  const heldFor = (businessProfileId: string) => {
    const target = resolveTikTokDeliverTarget({
      accountSlots: state.accountSlots,
      accountSlotTombstones: state.accountSlotTombstones,
      businessProfileId,
      businessProfileIds: state.businessProfileIds,
      draftAccountRef: accountRef,
    });
    return target.ok ? null : target.code;
  };
  if (job.businessProfileId) return heldFor(job.businessProfileId);
  const draft = job.draftId
    ? state.drafts.find(item => item.id === job.draftId) : undefined;
  if (draft) return heldFor(draft.profileId ?? 'main');
  // No snapshot and no valid draft: the job cannot prove which profile
  // chose its account. Any held profile parks it; a slot decision that
  // now chooses a different account (or none) parks it too. Only a
  // workspace with no TikTok slot decision at all, or one whose active
  // bound slot is exactly this job's account, lets it through.
  const profiles = state.businessProfileIds.length
    ? state.businessProfileIds : ['main'];
  for (const profileId of profiles) {
    const held = heldFor(profileId);
    if (held) return held;
  }
  const tombstones = state.accountSlotTombstones ?? [];
  const decision = (state.accountSlots ?? []).some(slot =>
      slot.platform === 'tiktok') ||
    tombstones.some(item =>
      item.startsWith('revoked:tiktok:') ||
      profiles.some(profileId =>
        item === tiktokTargetHoldMarker(profileId) ||
        item === tiktokLegacyChosenMarker(profileId)));
  if (!decision) return null;
  const chosen = profiles.some(profileId => {
    const target = resolveTikTokDeliverTarget({
      accountSlots: state.accountSlots,
      accountSlotTombstones: state.accountSlotTombstones,
      businessProfileId: profileId,
      businessProfileIds: state.businessProfileIds,
      draftAccountRef: accountRef,
    });
    return target.ok && target.via === 'slot' &&
      target.accountRef === accountRef;
  });
  // An explicit legacy choice is a decision FOR the old account; the
  // per-profile resolve above already returned ok for it, and the job
  // account is that legacy account, so it may post.
  const legacyChosen = profiles.some(profileId =>
    tombstones.includes(tiktokLegacyChosenMarker(profileId)));
  return chosen || legacyChosen ? null : 'tiktok_no_active_slot';
}
