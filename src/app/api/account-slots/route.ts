import { randomUUID } from 'node:crypto';
import { accountRequest, reply } from '@/lib/account-request';
import { effectivePlan } from '@/lib/accounts';
import { bindRevocationRace, bindSnapshot, cleanLegacySourcesForRevokedSlot, clearRevokedTombstones, isRevokedAccount, orphanSlotIds, resolveTikTokDeliverTarget, slotTombstonesFor, slotsOf, syncTikTokProfileLink, withTikTokTargetDecision, type BindSnapshot } from '@/lib/account-slots';
import {
  bindSlot, combinedSlotStatus, createEmptySlot, createSlotBody,
  patchSlot, patchSlotBody, removeSlot, resolveBind, type VerifiedBind,
} from '@/lib/account-slot-status';
import { readConnectorMachineStatuses, readConnectorStatus, resumeWaitingSlotJobs, revokeConnectorJobsForSlot } from '@/lib/connector-jobs';
import { holdDirectJobsForProfile, revokeDirectJobsForAccount } from '@/lib/tiktok-direct-queue';
import { accountSlotMode, accountSlotsAccess, accountSlotsEnabled, flowSlotConstraint } from '@/lib/account-slot-queue';
import { activeProfileId, profilesOf } from '@/lib/profiles';
import { tiktokAccountOwnerProfileId } from '@/lib/tiktok-profile-accounts';
import { listTikTokAccounts, setActiveTikTokAccount, tiktokAccountIds } from '@/lib/tiktok';
import { database, readPayload, readRow, startingWorkspace, updateWorkspace } from '@/lib/workspace-store';

// Account slots of the signed-in account. The ASIKO_ACCOUNT_SLOTS flag gates
// slot control honestly: off means the legacy pool is in charge for a
// workspace that never made a slot decision, internal is super-admin only,
// on is every signed-in account. Safety is never gated by the flag: with
// the flag off, a workspace that already holds slots (or a TikTok target
// hold) can still be viewed, a slot can still be revoked/deactivated, and
// the legacy TikTok target can be explicitly chosen back — creating,
// binding, or activating slots stays gated. A TikTok slot decision made
// earlier keeps controlling the posting target while the flag is off
// (fail-closed, never silently back to the old account).
// Sessions stay in the connector Chrome profile: this route never accepts a
// Google/TikTok cookie, session, or token. Binding a slot only stores an
// account identifier the server itself just detected in a fresh report.

const messages: Record<string, string> = {
  slot_limit: 'Jumlah slot sudah sesuai batas paket Anda. Upgrade paket untuk menambah slot.',
  slot_limit_downgrade: 'Slot melebihi batas paket sekarang. Pilih slot yang dipertahankan dulu.',
  duplicate_slot: 'Slot sudah ada.',
  duplicate_account: 'Akun itu sudah terhubung pada profil bisnis ini.',
  slot_not_found: 'Slot tidak ditemukan.',
  tiktok_profile_occupied: 'Profil bisnis ini sudah punya slot TikTok.',
  fallback_flow_only: 'Pilihan akun cadangan hanya untuk slot Flow.',
  profile_not_found: 'Profil bisnis tidak ditemukan.',
  bind_not_detected: 'Akun itu belum terdeteksi di connector. Login dulu lewat Layar connector, lalu muat ulang.',
  bind_forbidden: 'Pengikatan akun hanya untuk admin produksi.',
  bind_platform_mismatch: 'Akun itu terdeteksi untuk platform lain, bukan platform slot ini.',
  bind_ambiguous: 'Akun itu terdeteksi di lebih dari satu mesin/profil. Pilih mesin dan profil yang tepat.',
  bind_not_ready: 'Akun itu belum siap diikat: connector basi, profil mati, atau akun bermasalah. Periksa Layar connector.',
  slot_already_bound: 'Slot ini sudah terhubung ke akun. Cabut dulu bila ingin mengganti akun.',
  slot_revoked: 'Akun slot ini sudah dicabut dan tidak bisa diaktifkan lagi. Hubungkan kembali secara eksplisit lewat slot kosong bila memang diinginkan.',
  slot_orphan: 'Profil bisnis slot ini sudah tidak ada. Slot yatim tidak bisa diaktifkan atau dihubungkan; cabut slot ini.',
  account_slots_disabled: 'Fitur slot akun belum diaktifkan.',
  invalid: 'Isi slot belum benar.',
  conflict: 'Ruang kerja baru saja berubah. Coba lagi.',
};

function gate(account: { role: string }) {
  const { allowed } = accountSlotsAccess(process.env, account.role);
  return allowed ? undefined
    : reply({ code: 'account_slots_disabled', message: messages.account_slots_disabled }, 404);
}

/** Whether this workspace already carries a slot decision to protect. */
function hasSlotDecision(account: Parameters<typeof readRow>[1]): boolean {
  const db = database();
  try {
    const row = readRow(db, account);
    if (!row) return false;
    const data = readPayload(row.payload);
    // Any slot decision counts, including a workspace that only
    // remembers a revocation tombstone: losing emergency access there
    // would lock the owner out of the safety surface exactly when the
    // account was revoked.
    return (data.accountSlots?.length ?? 0) > 0 ||
      (data.accountSlotTombstones?.length ?? 0) > 0;
  } catch { return false; } finally { db.close(); }
}

/**
 * Emergency/safety access while the flag gates slot control: viewing,
 * revoking, deactivating, and explicitly restoring the legacy TikTok
 * target stay possible for a workspace that already made a slot
 * decision, so flag-off is a real safety valve instead of a lock.
 */
function emergencyGate(account: { role: string } & Parameters<typeof readRow>[1]) {
  if (!gate(account)) return undefined;
  return hasSlotDecision(account) ? undefined : gate(account);
}

async function productionReports(account: { role: string }) {
  const production = account.role === 'super_admin';
  let reports: ReturnType<typeof readConnectorMachineStatuses> = [];
  let tiktokAccounts: Awaited<ReturnType<typeof listTikTokAccounts>> = [];
  if (production) {
    try { reports = readConnectorMachineStatuses(); } catch { reports = []; }
    // Which fresh machines offer the live screen, so a Layar link is only
    // ever offered for a machine that is reporting now and has a screen.
    try {
      const status = readConnectorStatus()?.status as
        { machines?: { machine: string; screen?: boolean }[] } | undefined;
      const screens = new Map((status?.machines ?? []).map(item => [item.machine, item.screen === true]));
      reports = reports.map(report => ({ ...report, screen: report.fresh && screens.get(report.machine) === true }));
    } catch { reports = reports.map(report => ({ ...report, screen: false })); }
    try { tiktokAccounts = await listTikTokAccounts(); } catch { tiktokAccounts = []; }
  }
  return { production, reports, tiktokAccounts };
}

async function view(account: Parameters<typeof effectivePlan>[0], data: ReturnType<typeof startingWorkspace>) {
  const { production, reports, tiktokAccounts } = await productionReports(account);
  const profileIds = profilesOf(data).map(profile => profile.id);
  return {
    mode: accountSlotMode(),
    // Flag off but a slot decision exists: this view is the emergency
    // revoke/deactivate/restore-legacy surface, not slot control.
    emergency: accountSlotMode() === 'off',
    // Slot control (create/bind/activate) is only for the production
    // admin while the flag allows it; an ordinary account in internal
    // mode gets the safety surface (deactivate/revoke/restore-legacy),
    // never controls whose API calls would be refused.
    canControl: accountSlotMode() !== 'off' && production,
    // TikTok profiles whose posting currently parks fail-closed (no
    // active bound slot / revoked), with the reason, so the UI can say
    // so and offer the explicit legacy choice instead of silence.
    // Only the open business profile is shown on this page (audit UI
    // 2026-12-19): another profile's slots/accounts never appear here.
    activeProfileId: activeProfileId(data),
    tiktokTargetHeld: profileIds.filter(profileId => profileId === activeProfileId(data)).flatMap(profileId => {
      const target = resolveTikTokDeliverTarget({
        accountSlots: data.accountSlots,
        accountSlotTombstones: data.accountSlotTombstones,
        businessProfileId: profileId, businessProfileIds: profileIds });
      return target.ok ? [] : [{ profileId, code: target.code, legacyRevoked: target.code === 'tiktok_slot_revoked' }];
    }),
    plan: effectivePlan(account),
    // Ordinary accounts do not see production connector data; their slots
    // say so instead of reading as disconnected.
    productionVisible: production,
    profiles: profilesOf(data).filter(profile => profile.id === activeProfileId(data))
      .map(profile => ({ id: profile.id, name: profile.name, tiktokAccountId: profile.tiktokAccountId })),
    ...(() => {
      const combined = combinedSlotStatus({ slots: slotsOf(data, effectivePlan(account)), planId: effectivePlan(account), reports, tiktokAccounts, productionVisible: production, now: Date.now() });
      const activeId = activeProfileId(data);
      // Bind options must not offer an account another profile owns, via
      // its profile link or its bound slot.
      const otherOwned = (accountRef: string, username?: string) => {
        const owner = tiktokAccountOwnerProfileId(profilesOf(data), { openId: accountRef, username });
        if (owner) return owner !== activeId;
        return slotsOf(data, effectivePlan(account)).some(slot =>
          slot.platform === 'tiktok' && slot.businessProfileId !== activeId &&
          slot.accountRef === accountRef);
      };
      return { ...combined,
        slots: combined.slots.filter(slot => slot.businessProfileId === activeId),
        liveTikTokAccounts: combined.liveTikTokAccounts.filter(item => !otherOwned(item.openId, item.username)) };
    })(),
  };
}

export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const denied = emergencyGate(account); if (denied) return denied;
  const db = database();
  try {
    const row = readRow(db, account);
    const data = row ? readPayload(row.payload) : startingWorkspace(account);
    return reply(await view(account, data));
  } finally { db.close(); }
}

async function result(outcome: ReturnType<typeof updateWorkspace>, account: Parameters<typeof effectivePlan>[0], status = 200, extra?: Record<string, unknown>) {
  if (outcome === 'conflict') return reply({ code: 'conflict', message: messages.conflict }, 409);
  if (typeof outcome === 'string') return reply({ code: outcome, message: messages[outcome] ?? 'Perubahan belum bisa disimpan.' },
    outcome === 'slot_not_found' || outcome === 'profile_not_found' ? 404 : 422);
  return reply({ ...await view(account, outcome.data), ...extra }, status);
}

export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined);
  // Explicitly choosing the legacy TikTok target back is a safety
  // decision, allowed even while the flag gates slot control. It is the
  // only way posting returns to the draft/global account after a slot
  // was revoked/deactivated; a revoked legacy account still refuses.
  if (body && typeof body === 'object' && body.restoreLegacyTarget === true) {
    const denied = emergencyGate(account); if (denied) return denied;
    const profileId = typeof body.businessProfileId === 'string' ? body.businessProfileId : '';
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(profileId)) {
      return reply({ code: 'invalid', message: messages.invalid }, 400);
    }
    return result(updateWorkspace(account, data => {
      if (!profilesOf(data).some(profile => profile.id === profileId)) return 'profile_not_found';
      // An active bound slot keeps controlling the target; restoring
      // legacy beside it would promise a switch that does not happen.
      const active = (data.accountSlots ?? []).some(slot =>
        slot.platform === 'tiktok' && slot.businessProfileId === profileId &&
        slot.active && slot.accountRef);
      if (active) return 'slot_already_bound';
      // Choosing the legacy target back must not "succeed" when that
      // legacy account itself is revoked: the banner would stay and
      // posting would still park, behind a success message. Refuse
      // plainly; explicit re-bind is the way back for a revoked account.
      const legacyRefs = [...new Set([
        profilesOf(data).find(profile => profile.id === profileId)?.tiktokAccountId,
        ...(data.drafts ?? []).filter(draft =>
          (draft.profileId ?? 'main') === profileId)
          .map(draft => draft.tiktokAccountId),
      ].filter((ref): ref is string => !!ref))];
      const profileIds = profilesOf(data).map(profile => profile.id);
      if (legacyRefs.length && legacyRefs.every(ref =>
        profileIds.some(id => isRevokedAccount(
          data.accountSlotTombstones, 'tiktok', id, ref)))) {
        return 'slot_revoked';
      }
      return { ...data, accountSlotTombstones:
        withTikTokTargetDecision(data.accountSlotTombstones, profileId, 'legacy') };
    }), account);
  }
  const denied = gate(account); if (denied) return denied;
  const parsed = createSlotBody.safeParse(body);
  if (!parsed.success) return reply({ code: 'invalid', message: messages.invalid }, 400);
  const planId = effectivePlan(account);
  return result(updateWorkspace(account, data => {
    if (!profilesOf(data).some(profile => profile.id === parsed.data.businessProfileId)) return 'profile_not_found';
    const created = createEmptySlot(slotsOf(data, planId), parsed.data, planId, `slot:${randomUUID()}`);
    return created.ok ? { ...data, accountSlots: created.slots } : created.code;
  }), account, 201);
}

export async function PATCH(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const parsed = patchSlotBody.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid', message: messages.invalid }, 400);
  // Flag off: only the safety moves stay open (deactivate, optionally
  // restoring the legacy target explicitly). Activating/binding/renaming
  // is slot control and stays gated.
  const safetyMove = parsed.data.active === false && !parsed.data.bind &&
    parsed.data.label === undefined && parsed.data.allowFallback === undefined &&
    parsed.data.retainSlotIds === undefined;
  const denied = safetyMove ? emergencyGate(account) : gate(account);
  if (denied) return denied;
  const planId = effectivePlan(account);

  // Binding is verified against fresh server-side detection, never trusted
  // from the client: Flow must match a fresh connector report tuple exactly,
  // TikTok must be a known connected account. Production reports belong to
  // the shared connector, so only the super-admin may bind from them.
  let verifiedBind: VerifiedBind | undefined;
  // Tombstones AND bound slots as they stood when the bind was verified.
  // Inside the workspace update, a revoke that committed between
  // verification and update must win: clearing it would resurrect an
  // account revoked after the user confirmed the bind. The bound-slot
  // half distinguishes a re-revoke over an already-existing tombstone
  // (its slot disappears) from the deliberate re-bind case (tombstone
  // present, slot still there), which is cleared.
  let verifiedSnapshot: BindSnapshot | undefined;
  let bindPlatform: 'flow' | 'tiktok' | undefined;
  if (parsed.data.bind) {
    if (account.role !== 'super_admin') {
      return reply({ code: 'bind_forbidden', message: messages.bind_forbidden }, 403);
    }
    // The slot's own platform decides what may bind to it; an occupied slot
    // is never re-bound silently. bindSlot re-checks both inside the
    // workspace update, so a race cannot slip past this read.
    const db = database();
    let target;
    try {
      const row = readRow(db, account);
      const data = row ? readPayload(row.payload) : startingWorkspace(account);
      target = slotsOf(data, planId).find(item => item.id === parsed.data.id);
      verifiedSnapshot = bindSnapshot(slotsOf(data, planId),
        data.accountSlotTombstones);
    } finally { db.close(); }
    if (!target) return reply({ code: 'slot_not_found', message: messages.slot_not_found }, 404);
    if (target.accountRef) {
      return reply({ code: 'slot_already_bound', message: messages.slot_already_bound }, 422);
    }
    const { reports, tiktokAccounts } = await productionReports(account);
    const resolved = resolveBind(target.platform, parsed.data.bind, reports, tiktokAccounts);
    if (!resolved.ok) return reply({ code: resolved.code, message: messages[resolved.code] }, 422);
    verifiedBind = resolved.bind;
    bindPlatform = target.platform;
  }

  const outcome = updateWorkspace(account, data => {
    let slots = slotsOf(data, planId);
    const target = slots.find(item => item.id === parsed.data.id);
    if (!target) return 'slot_not_found';
    // Orphan slot (its business profile is gone): shown and revocable, but
    // never activated or bound.
    if ((parsed.data.active === true || verifiedBind) &&
      orphanSlotIds(slots, profilesOf(data).map(profile => profile.id)).has(target.id)) {
      return 'slot_orphan';
    }
    // A bound slot whose account was revoked cannot be re-activated behind
    // the tombstone; explicit re-bind into an empty slot is the way back.
    if (parsed.data.active === true && target.accountRef &&
      profilesOf(data).some(profile => isRevokedAccount(
        data.accountSlotTombstones, target.platform, profile.id, target.accountRef))) {
      return 'slot_revoked';
    }
    let tombstones = data.accountSlotTombstones;
    if (verifiedBind) {
      if (target.platform !== bindPlatform) return 'conflict';
      const profileIds = profilesOf(data).map(profile => profile.id);
      if (bindRevocationRace(verifiedSnapshot, slots,
          data.accountSlotTombstones, target.platform,
          verifiedBind.accountRef, profileIds)) {
        return 'conflict';
      }
      const bound = bindSlot(slots, parsed.data.id, verifiedBind);
      if (!bound.ok) return bound.code;
      slots = bound.slots;
      // Explicit re-bind is the deliberate act that clears revocation.
      tombstones = clearRevokedTombstones(tombstones, target.platform,
        target.businessProfileId, verifiedBind.accountRef,
        profilesOf(data).map(profile => profile.id));
    }
    // Binding into a group with no active slot activates the bound slot:
    // an empty slot never auto-activates, but a just-bound account with no
    // active competitor is the user's evident choice.
    const boundSlot = slots.find(item => item.id === parsed.data.id);
    const activateBound = !!verifiedBind && parsed.data.active === undefined && !!boundSlot &&
      !slots.some(item => item.platform === boundSlot.platform &&
        item.businessProfileId === boundSlot.businessProfileId && item.active);
    const patched = patchSlot(slots,
      { ...parsed.data, bind: undefined, ...(activateBound ? { active: true } : {}) },
      new Date().toISOString(), planId);
    if (!patched.ok) return patched.code;
    // TikTok target decision markers: activating a bound slot (or binding
    // into the active slot) is the slot decision; deactivating parks
    // posting (hold) unless the user explicitly restores the legacy
    // target in the same move. An empty slot activated also holds.
    if (target.platform === 'tiktok') {
      const after = patched.slots.find(item => item.id === parsed.data.id);
      if (after?.active && after.accountRef) {
        tombstones = withTikTokTargetDecision(tombstones, target.businessProfileId, 'slot');
      } else if (parsed.data.active === false) {
        if (parsed.data.restoreLegacyTarget && target.accountRef &&
            profilesOf(data).some(profile => isRevokedAccount(
              data.accountSlotTombstones, 'tiktok', profile.id, target.accountRef)) &&
            // The legacy target is this slot's own revoked account: it
            // cannot be chosen back in the same move.
            !(data.drafts ?? []).some(draft =>
              (draft.profileId ?? 'main') === target.businessProfileId &&
              draft.tiktokAccountId && draft.tiktokAccountId !== target.accountRef &&
              !profilesOf(data).some(profile => isRevokedAccount(
                data.accountSlotTombstones, 'tiktok', profile.id, draft.tiktokAccountId)))) {
          return 'slot_revoked';
        }
        tombstones = withTikTokTargetDecision(tombstones, target.businessProfileId,
          parsed.data.restoreLegacyTarget ? 'legacy' : 'hold');
      } else if (after?.active && !after.accountRef) {
        tombstones = withTikTokTargetDecision(tombstones, target.businessProfileId, 'hold');
      }
    }
    let next = { ...data, accountSlots: patched.slots, accountSlotTombstones: tombstones };
    // TikTok: the active slot is the posting target for new content of its
    // business profile, so the profile's legacy link follows activation and
    // binding of an already-active slot. Deactivating, or activating an
    // empty slot, clears the link instead of leaving the old account aimed.
    // Existing drafts keep the account they were made for; the render queue
    // itself is controlled by the Flow slot only.
    const slot = patched.slots.find(item => item.id === parsed.data.id);
    if (slot?.platform === 'tiktok' &&
      (parsed.data.active !== undefined || (verifiedBind && slot.active))) {
      const linkedNow = profilesOf(data)
        .find(profile => profile.id === slot.businessProfileId)?.tiktokAccountId;
      // Deactivating only unlinks when the profile link is this slot's own
      // account; it must not clear a link aimed at another account.
      if (slot.active || linkedNow === slot.accountRef) {
        next = syncTikTokProfileLink(
          { ...next, profiles: profilesOf(next) },
          slot.businessProfileId,
          slot.active ? slot.accountRef : undefined,
        );
      }
    }
    return next;
  });
  // TikTok: activating/binding the active slot of the OPEN business
  // profile also sets the global active TikTok account, so new drafts made
  // in that profile aim at the slot's account. A slot of another profile
  // only syncs its own profile link; it must not hijack the open profile.
  // Existing drafts and direct deliver/post jobs keep their own target.
  if (typeof outcome !== 'string' && account.role === 'super_admin') {
    const slot = slotsOf(outcome.data, planId).find(item => item.id === parsed.data.id);
    if (slot?.platform === 'tiktok' && slot.active && slot.accountRef &&
      slot.businessProfileId === activeProfileId(outcome.data) &&
      tiktokAccountIds().includes(slot.accountRef) &&
      !isRevokedAccount(outcome.data.accountSlotTombstones, 'tiktok', slot.businessProfileId, slot.accountRef)) {
      try { setActiveTikTokAccount(slot.accountRef); } catch { /* profile link already synced */ }
    }
  }
  // Deactivating the TikTok slot that controlled a profile (without
  // explicitly restoring the legacy target) parks that profile's
  // scheduled and in-flight direct posts in review, lease cleared, so a
  // late finish is refused instead of posting to the stopped account.
  if (typeof outcome !== 'string' && account.role === 'super_admin' &&
      parsed.data.active === false && !parsed.data.restoreLegacyTarget) {
    const slot = slotsOf(outcome.data, planId).find(item => item.id === parsed.data.id);
    if (slot?.platform === 'tiktok') {
      const remainingActive = slotsOf(outcome.data, planId).some(item =>
        item.platform === 'tiktok' &&
        item.businessProfileId === slot.businessProfileId &&
        item.active && item.accountRef);
      if (!remainingActive) {
        try { holdDirectJobsForProfile(slot.businessProfileId, slot.accountRef); }
        catch { /* claim/finish guards park on next touch */ }
      }
    }
  }
  // Activating a Flow slot resumes jobs parked on the previous slot, as the
  // same rows. Only the shared production workspace feeds the connector queue.
  if (typeof outcome !== 'string' && account.role === 'super_admin' && accountSlotsEnabled()) {
    const slot = slotsOf(outcome.data, planId).find(item => item.id === parsed.data.id);
    if (slot?.platform === 'flow' && slot.active) {
      const decision = flowSlotConstraint(outcome.data, slot.businessProfileId, planId);
      if (decision.ok) { try { resumeWaitingSlotJobs(decision.constraint); } catch { /* queue reconciles on next claim */ } }
    }
  }
  return result(outcome, account);
}

export async function DELETE(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  // Revoking is a safety move: never locked by the flag.
  const denied = emergencyGate(account); if (denied) return denied;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  const restoreLegacy = new URL(request.url).searchParams.get('restoreLegacy') === '1';
  if (!id) return reply({ code: 'invalid', message: messages.invalid }, 400);
  const planId = effectivePlan(account);
  let revoked: ReturnType<typeof cleanLegacySourcesForRevokedSlot>['cleanup'] | undefined;
  let revokedSlot: { platform: string; accountRef?: string; machine?: string; profileRef?: string } | undefined;
  const outcome = updateWorkspace(account, data => {
    const slots = slotsOf(data, planId);
    const target = slots.find(item => item.id === id);
    const removed = removeSlot(slots, id);
    if (!removed.ok || !target) return removed.ok ? 'slot_not_found' : removed.code;
    // Revocation tombstones the account identity (platform, profile,
    // accountRef), not only a legacy id, so a bound slot cannot resurrect
    // as a legacy slot on the next read. Explicit re-bind stays possible.
    const tombstones = new Set(data.accountSlotTombstones ?? []);
    for (const tombstone of slotTombstonesFor(target)) tombstones.add(tombstone);
    // And it cleans the legacy sources that could keep using the account
    // behind the slot's back: the Flow pool entry, the profile's TikTok
    // link, and drafts aimed at it (parked, never silently re-aimed). The
    // connector Chrome session itself is not logged out by this.
    const cleaned = cleanLegacySourcesForRevokedSlot(data, target);
    revoked = cleaned.cleanup;
    // Revoking the TikTok slot that controlled posting parks the profile
    // (hold marker) instead of re-aiming it at the old draft/global
    // account — unless another bound slot stays active, or the user
    // explicitly chose the legacy target back in this same move.
    let nextTombstones = [...tombstones];
    if (target.platform === 'tiktok') {
      const remainingActive = removed.slots.some(slot =>
        slot.platform === 'tiktok' &&
        slot.businessProfileId === target.businessProfileId &&
        slot.active && slot.accountRef);
      if (!remainingActive && (target.active || target.accountRef || restoreLegacy)) {
        nextTombstones = withTikTokTargetDecision(nextTombstones,
          target.businessProfileId, restoreLegacy ? 'legacy' : 'hold');
      }
    }
    revokedSlot = { platform: target.platform, accountRef: target.accountRef,
      machine: target.machine, profileRef: target.profileRef };
    return { ...cleaned.data, accountSlots: removed.slots, accountSlotTombstones: nextTombstones };
  });
  // In-flight work for the revoked account stops landing: a claimed/
  // running render bound to it is marked terminal/review with its lease
  // cleared (its late deliver is refused, so the video never posts), and
  // its scheduled/in-flight direct posts go to review with their lease
  // cleared. The physical render/post in the connector window is not
  // killed. Only the shared production workspace feeds those queues, so
  // only the super-admin's revocation touches them.
  let revokedJobs: { render: number; direct: number } | undefined;
  if (typeof outcome !== 'string' && account.role === 'super_admin' && revokedSlot?.accountRef) {
    revokedJobs = { render: 0, direct: 0 };
    try {
      if (revokedSlot.platform === 'flow')
        revokedJobs.render = revokeConnectorJobsForSlot({ slotId: id, accountRef: revokedSlot.accountRef });
      if (revokedSlot.platform === 'tiktok')
        revokedJobs.direct = revokeDirectJobsForAccount(revokedSlot.accountRef);
    } catch { /* tombstone + cleanup already saved; queues sweep on claim */ }
  }
  return result(outcome, account, 200,
    revoked ? { revoked, revokedSlot, ...(revokedJobs ? { revokedJobs } : {}) } : undefined);
}
