import { randomUUID } from 'node:crypto';
import { accountRequest, reply } from '@/lib/account-request';
import { effectivePlan } from '@/lib/accounts';
import { slotsOf } from '@/lib/account-slots';
import { combinedSlotStatus, createEmptySlot, createSlotBody, patchSlot, patchSlotBody, removeSlot } from '@/lib/account-slot-status';
import { readConnectorMachineStatuses, resumeWaitingSlotJobs } from '@/lib/connector-jobs';
import { accountSlotsEnabled, flowSlotConstraint } from '@/lib/account-slot-queue';
import { profilesOf } from '@/lib/profiles';
import { listTikTokAccounts } from '@/lib/tiktok';
import { database, readPayload, readRow, startingWorkspace, updateWorkspace } from '@/lib/workspace-store';

// Account slots of the signed-in account: GET returns slot metadata combined
// with live connector/TikTok status and plan limits; POST creates an empty
// slot; PATCH renames, activates, or toggles Flow fallback; DELETE ?id=
// removes slot metadata only. Sessions stay in the connector Chrome profile:
// this route never accepts a Google/TikTok cookie, session, or token, and it
// does not touch the render/posting paths.

const messages: Record<string, string> = {
  slot_limit: 'Jumlah slot sudah sesuai batas paket Anda. Upgrade paket untuk menambah slot.',
  duplicate_slot: 'Slot sudah ada.',
  duplicate_account: 'Akun itu sudah terhubung pada profil bisnis ini.',
  slot_not_found: 'Slot tidak ditemukan.',
  tiktok_profile_occupied: 'Profil bisnis ini sudah punya slot TikTok.',
  fallback_flow_only: 'Pilihan akun cadangan hanya untuk slot Flow.',
  profile_not_found: 'Profil bisnis tidak ditemukan.',
  invalid: 'Isi slot belum benar.',
  conflict: 'Ruang kerja baru saja berubah. Coba lagi.',
};

async function view(account: Parameters<typeof effectivePlan>[0], data: ReturnType<typeof startingWorkspace>) {
  // Connector machines and the server's TikTok accounts belong to the
  // production side; ordinary accounts only see their own slot metadata.
  const production = account.role === 'super_admin';
  let reports: ReturnType<typeof readConnectorMachineStatuses> = [];
  let tiktokAccounts: Awaited<ReturnType<typeof listTikTokAccounts>> = [];
  if (production) {
    try { reports = readConnectorMachineStatuses(); } catch { reports = []; }
    try { tiktokAccounts = await listTikTokAccounts(); } catch { tiktokAccounts = []; }
  }
  return {
    plan: effectivePlan(account),
    profiles: profilesOf(data).map(profile => ({ id: profile.id, name: profile.name, tiktokAccountId: profile.tiktokAccountId })),
    ...combinedSlotStatus({ slots: slotsOf(data), planId: effectivePlan(account), reports, tiktokAccounts }),
  };
}

export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const db = database();
  try {
    const row = readRow(db, account);
    const data = row ? readPayload(row.payload) : startingWorkspace(account);
    return reply(await view(account, data));
  } finally { db.close(); }
}

async function result(outcome: ReturnType<typeof updateWorkspace>, account: Parameters<typeof effectivePlan>[0], status = 200) {
  if (outcome === 'conflict') return reply({ code: 'conflict', message: messages.conflict }, 409);
  if (typeof outcome === 'string') return reply({ code: outcome, message: messages[outcome] ?? 'Perubahan belum bisa disimpan.' },
    outcome === 'slot_not_found' || outcome === 'profile_not_found' ? 404 : 422);
  return reply(await view(account, outcome.data), status);
}

export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const parsed = createSlotBody.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid', message: messages.invalid }, 400);
  const planId = effectivePlan(account);
  return result(updateWorkspace(account, data => {
    if (!profilesOf(data).some(profile => profile.id === parsed.data.businessProfileId)) return 'profile_not_found';
    const created = createEmptySlot(slotsOf(data), parsed.data, planId, `slot:${randomUUID()}`);
    return created.ok ? { ...data, accountSlots: created.slots } : created.code;
  }), account, 201);
}

export async function PATCH(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const parsed = patchSlotBody.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid', message: messages.invalid }, 400);
  const outcome = updateWorkspace(account, data => {
    const patched = patchSlot(slotsOf(data), parsed.data);
    return patched.ok ? { ...data, accountSlots: patched.slots } : patched.code;
  });
  // Activating a Flow slot resumes jobs parked on the previous slot, as the
  // same rows. Only the shared production workspace feeds the connector queue.
  if (typeof outcome !== 'string' && account.role === 'super_admin' && accountSlotsEnabled()) {
    const slot = slotsOf(outcome.data).find(item => item.id === parsed.data.id);
    if (slot?.platform === 'flow' && slot.active) {
      const decision = flowSlotConstraint(outcome.data, slot.businessProfileId);
      if (decision.ok) { try { resumeWaitingSlotJobs(decision.constraint); } catch { /* queue resumes on next activation */ } }
    }
  }
  return result(outcome, account);
}

export async function DELETE(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!id) return reply({ code: 'invalid', message: messages.invalid }, 400);
  return result(updateWorkspace(account, data => {
    const removed = removeSlot(slotsOf(data), id);
    return removed.ok ? { ...data, accountSlots: removed.slots } : removed.code;
  }), account);
}
