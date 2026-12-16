import { randomUUID } from 'node:crypto';
import { accountRequest, reply } from '@/lib/account-request';
import { effectivePlan } from '@/lib/accounts';
import { cleanLegacySourcesForRevokedSlot, slotTombstonesFor, slotsOf, syncTikTokProfileLink } from '@/lib/account-slots';
import {
  bindSlot, combinedSlotStatus, createEmptySlot, createSlotBody,
  patchSlot, patchSlotBody, removeSlot, resolveBind, type VerifiedBind,
} from '@/lib/account-slot-status';
import { readConnectorMachineStatuses, readConnectorStatus, resumeWaitingSlotJobs } from '@/lib/connector-jobs';
import { accountSlotMode, accountSlotsAccess, accountSlotsEnabled, flowSlotConstraint } from '@/lib/account-slot-queue';
import { profilesOf } from '@/lib/profiles';
import { listTikTokAccounts } from '@/lib/tiktok';
import { database, readPayload, readRow, startingWorkspace, updateWorkspace } from '@/lib/workspace-store';

// Account slots of the signed-in account. The ASIKO_ACCOUNT_SLOTS flag gates
// this API honestly: off hides it for everyone (the legacy pool is in
// charge), internal is super-admin only, on is every signed-in account.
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
  account_slots_disabled: 'Fitur slot akun belum diaktifkan.',
  invalid: 'Isi slot belum benar.',
  conflict: 'Ruang kerja baru saja berubah. Coba lagi.',
};

function gate(account: { role: string }) {
  const { allowed } = accountSlotsAccess(process.env, account.role);
  return allowed ? undefined
    : reply({ code: 'account_slots_disabled', message: messages.account_slots_disabled }, 404);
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
  return {
    mode: accountSlotMode(),
    plan: effectivePlan(account),
    // Ordinary accounts do not see production connector data; their slots
    // say so instead of reading as disconnected.
    productionVisible: production,
    profiles: profilesOf(data).map(profile => ({ id: profile.id, name: profile.name, tiktokAccountId: profile.tiktokAccountId })),
    ...combinedSlotStatus({ slots: slotsOf(data, effectivePlan(account)), planId: effectivePlan(account), reports, tiktokAccounts, productionVisible: production }),
  };
}

export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const denied = gate(account); if (denied) return denied;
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
  const denied = gate(account); if (denied) return denied;
  const parsed = createSlotBody.safeParse(await request.json().catch(() => undefined));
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
  const denied = gate(account); if (denied) return denied;
  const parsed = patchSlotBody.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid', message: messages.invalid }, 400);
  const planId = effectivePlan(account);

  // Binding is verified against fresh server-side detection, never trusted
  // from the client: Flow must match a fresh connector report tuple exactly,
  // TikTok must be a known connected account. Production reports belong to
  // the shared connector, so only the super-admin may bind from them.
  let verifiedBind: VerifiedBind | undefined;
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
    } finally { db.close(); }
    if (!target) return reply({ code: 'slot_not_found', message: messages.slot_not_found }, 404);
    if (target.accountRef) {
      return reply({ code: 'slot_already_bound', message: messages.slot_already_bound }, 422);
    }
    const { reports, tiktokAccounts } = await productionReports(account);
    const resolved = resolveBind(target.platform, parsed.data.bind, reports, tiktokAccounts);
    if (!resolved.ok) return reply({ code: resolved.code, message: messages[resolved.code] }, 422);
    verifiedBind = resolved.bind;
  }

  const outcome = updateWorkspace(account, data => {
    let slots = slotsOf(data, planId);
    if (verifiedBind) {
      const bound = bindSlot(slots, parsed.data.id, verifiedBind);
      if (!bound.ok) return bound.code;
      slots = bound.slots;
    }
    const patched = patchSlot(slots, { ...parsed.data, bind: undefined }, new Date().toISOString(), planId);
    if (!patched.ok) return patched.code;
    let next = { ...data, accountSlots: patched.slots };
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
  const denied = gate(account); if (denied) return denied;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!id) return reply({ code: 'invalid', message: messages.invalid }, 400);
  const planId = effectivePlan(account);
  let revoked: ReturnType<typeof cleanLegacySourcesForRevokedSlot>['cleanup'] | undefined;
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
    return { ...cleaned.data, accountSlots: removed.slots, accountSlotTombstones: [...tombstones] };
  });
  return result(outcome, account, 200, revoked ? { revoked } : undefined);
}
