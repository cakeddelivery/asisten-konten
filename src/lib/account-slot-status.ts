import { z } from 'zod';
import {
  activateSlot, addSlot, normalizeSlots, removeSlot, slotLimit,
  type AccountSlot, type AccountSlotPlatform, type PlanId, type SlotResult,
} from './account-slots';
import { normalizeConnectorResources, resourceSummary, type ConnectorResources } from './connector-resources';

// Combined, read-only status for account slots. Inputs are the slot metadata
// from the workspace, the connector's per-machine reports, and the TikTok
// accounts the server already knows. No cookie/session value is accepted or
// returned here: a slot only ever carries detected account identifiers.

export const slotStatuses = ['siap', 'perlu_login', 'kedaluwarsa', 'terputus', 'kredit_belum_terbaca'] as const;
export type SlotStatus = (typeof slotStatuses)[number];

export type ConnectorMachineReport = {
  machine: string;
  reportedAt: number;
  fresh: boolean;
  profiles?: {
    id?: unknown; status?: unknown; account?: unknown; credits?: unknown;
    accounts?: { account?: unknown; credits?: unknown; refreshAt?: unknown; gate?: unknown; problem?: unknown }[];
    tiktok?: { accountId?: unknown; username?: unknown } | null;
  }[];
  worker?: { renderer?: unknown; busy?: unknown; running?: unknown };
  resources?: unknown;
};

export type TikTokAccountStatus = {
  openId: string;
  username?: string;
  displayName?: string;
  status: 'connected' | 'expired' | 'unavailable';
  active?: boolean;
  canPublish?: boolean;
  browser?: boolean;
};

export type SlotStatusView = AccountSlot & {
  status: SlotStatus;
  liveCredits?: number | null;
  liveMachine?: string;
  liveProfileRef?: string;
  note?: string;
  overPlanLimit?: boolean;
};

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;

type LiveFlow = { machine: string; profileRef: string; account: string; credits: number | null; fresh: boolean; problem?: string; activeInWindow: boolean };

export function liveFlowAccounts(reports: readonly ConnectorMachineReport[]): LiveFlow[] {
  return reports.flatMap(report => (report.profiles ?? []).flatMap(profile => {
    const profileRef = text(profile.id) ?? '';
    const list = profile.accounts?.length
      ? profile.accounts
      : text(profile.account) ? [{ account: profile.account, credits: profile.credits }] : [];
    return list.flatMap(item => {
      const account = text(item.account);
      if (!account) return [];
      return [{
        machine: report.machine, profileRef, account: account.toLowerCase(),
        credits: num(item.credits), fresh: report.fresh,
        problem: text(item.gate) ?? text(item.problem),
        activeInWindow: account === text(profile.account),
      }];
    });
  }));
}

function flowStatus(slot: AccountSlot, live: LiveFlow[], anyFresh: boolean): SlotStatusView {
  if (!slot.accountRef) return { ...slot, status: 'perlu_login', note: 'Slot belum terhubung ke akun Flow.' };
  const match = live.find(item => item.account === slot.accountRef!.toLowerCase() &&
    (!slot.machine || item.machine === slot.machine));
  if (match && !match.fresh) return { ...slot, status: 'terputus', liveMachine: match.machine, liveProfileRef: match.profileRef, note: 'Connector mesin ini berhenti melapor.' };
  if (!match) {
    if (!anyFresh) return { ...slot, status: 'terputus', note: 'Tidak ada connector yang melapor.' };
    return { ...slot, status: slot.lastErrorCode === 'reauth_required' || slot.creditsReadAt ? 'kedaluwarsa' : 'perlu_login',
      note: 'Akun tidak terdeteksi di jendela Flow connector.' };
  }
  if (match.problem) return { ...slot, status: 'kedaluwarsa', liveMachine: match.machine, liveProfileRef: match.profileRef, note: match.problem };
  if (match.credits === null) return { ...slot, status: 'kredit_belum_terbaca', liveCredits: null, liveMachine: match.machine, liveProfileRef: match.profileRef };
  return { ...slot, status: 'siap', credits: match.credits, liveCredits: match.credits, liveMachine: match.machine, liveProfileRef: match.profileRef };
}

function tiktokStatus(slot: AccountSlot, accounts: readonly TikTokAccountStatus[], anyFresh: boolean): SlotStatusView {
  if (!slot.accountRef) return { ...slot, status: 'perlu_login', note: 'Slot belum terhubung ke akun TikTok.' };
  const match = accounts.find(item => item.openId === slot.accountRef);
  if (!match) return { ...slot, status: anyFresh ? 'kedaluwarsa' : 'terputus', note: 'Akun TikTok tidak terdeteksi.' };
  return {
    ...slot,
    handle: slot.handle ?? (match.username ? `@${match.username.replace(/^@/, '')}` : undefined),
    status: match.status === 'connected' ? 'siap' : 'kedaluwarsa',
    note: match.status === 'connected' ? undefined : 'Sesi TikTok perlu dihubungkan ulang.',
  };
}

export function combinedSlotStatus(input: {
  slots: readonly AccountSlot[];
  planId: PlanId | undefined;
  reports?: readonly ConnectorMachineReport[];
  tiktokAccounts?: readonly TikTokAccountStatus[];
  now?: number;
}) {
  const reports = input.reports ?? [];
  const live = liveFlowAccounts(reports);
  const anyFresh = reports.some(report => report.fresh);
  const normalized = normalizeSlots(input.slots);
  const overLimit = (platform: AccountSlotPlatform) =>
    normalized.filter(slot => slot.platform === platform).length > slotLimit(input.planId, platform);
  const slots = normalized.map(slot => ({
    ...(slot.platform === 'flow'
      ? flowStatus(slot, live, anyFresh)
      : tiktokStatus(slot, input.tiktokAccounts ?? [], anyFresh)),
    overPlanLimit: overLimit(slot.platform),
  }));
  const limit = (platform: AccountSlotPlatform) => {
    const value = slotLimit(input.planId, platform);
    return Number.isFinite(value) ? value : null;
  };
  return {
    slots,
    machines: reports.map(report => {
      const resources: ConnectorResources | undefined = normalizeConnectorResources(report.resources);
      return {
        machine: report.machine, reportedAt: report.reportedAt, fresh: report.fresh,
        profiles: report.profiles?.length ?? 0,
        renderer: report.worker?.renderer === true, busy: report.worker?.busy === true,
        // A held machine stays visible with its reason; a healthy machine
        // next to it never covers it up. Old reports have no resources.
        held: resources?.held === true,
        resourceReason: resources?.reason ?? null,
        resourceSummary: resourceSummary(resources) ?? null,
        resources: resources ?? null,
      };
    }),
    liveTikTokAccounts: (input.tiktokAccounts ?? []).map(item => ({ openId: item.openId, username: item.username, status: item.status })),
    liveFlowAccounts: live.map(item => ({ machine: item.machine, profileRef: item.profileRef, account: item.account, credits: item.credits, fresh: item.fresh, activeInWindow: item.activeInWindow })),
    limits: {
      flow: { used: slots.filter(slot => slot.platform === 'flow').length, limit: limit('flow') },
      tiktok: { used: slots.filter(slot => slot.platform === 'tiktok').length, limit: limit('tiktok') },
    },
  };
}

// ---- Request bodies. Strict objects: cookie/session/token fields are refused. ----

const label = z.string().trim().min(1).max(80);
const profileId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const shortText = z.string().trim().min(1).max(80);

export const createSlotBody = z.strictObject({
  platform: z.enum(['flow', 'tiktok']),
  label,
  businessProfileId: profileId,
});

export const patchSlotBody = z.strictObject({
  id: z.string().min(1).max(160),
  label: label.optional(),
  active: z.boolean().optional(),
  allowFallback: z.boolean().optional(),
  // Downgrade retention choice: which slots of the platform stay usable.
  retainSlotIds: z.array(z.string().min(1).max(160)).max(500).optional(),
  // Bind an empty slot to an account the server itself detected. The route
  // verifies this exact tuple against fresh connector/TikTok reports before
  // storing it; no cookie/session value is ever accepted.
  bind: z.strictObject({
    accountRef: z.string().trim().min(1).max(254),
    machine: shortText.optional(),
    profileRef: shortText.optional(),
    handle: shortText.optional(),
  }).optional(),
}).refine(body => body.label !== undefined || body.active !== undefined ||
  body.allowFallback !== undefined || body.bind !== undefined || body.retainSlotIds !== undefined,
  { message: 'Tidak ada perubahan.' });

export function createEmptySlot(
  slots: readonly AccountSlot[],
  input: z.infer<typeof createSlotBody>,
  planId: PlanId | undefined,
  id: string,
  now = new Date().toISOString(),
): SlotResult {
  const current = normalizeSlots(slots);
  const hasActive = current.some(slot => slot.platform === input.platform && slot.businessProfileId === input.businessProfileId && slot.active);
  return addSlot(current, {
    id, platform: input.platform, label: input.label, businessProfileId: input.businessProfileId,
    active: !hasActive, allowFallback: false, createdAt: now, updatedAt: now,
  }, planId);
}

export function patchSlot(
  slots: readonly AccountSlot[],
  input: z.infer<typeof patchSlotBody>,
  now = new Date().toISOString(),
  planId?: PlanId,
): SlotResult | { ok: false; code: 'fallback_flow_only' } {
  let current = normalizeSlots(slots);
  const target = current.find(slot => slot.id === input.id);
  if (!target) return { ok: false, code: 'slot_not_found' };
  if (input.allowFallback !== undefined && target.platform !== 'flow') return { ok: false, code: 'fallback_flow_only' };
  current = current.map(slot => slot.id === input.id ? {
    ...slot,
    label: input.label ?? slot.label,
    allowFallback: slot.platform === 'flow' ? input.allowFallback ?? slot.allowFallback : false,
    active: input.active === false ? false : slot.active,
    updatedAt: now,
  } : slot);
  if (input.active === true) return activateSlot(current, input.id, now, planId, input.retainSlotIds);
  return { ok: true, slots: normalizeSlots(current) };
}

/**
 * Binds a slot to a detected account. The caller (API route) must already
 * have verified the account/machine/profile tuple against fresh server-side
 * reports; this function only enforces slot invariants.
 */
export function bindSlot(
  slots: readonly AccountSlot[],
  id: string,
  bind: { accountRef: string; machine?: string; profileRef?: string; handle?: string },
  now = new Date().toISOString(),
): SlotResult {
  const current = normalizeSlots(slots);
  const target = current.find(slot => slot.id === id);
  if (!target) return { ok: false, code: 'slot_not_found' };
  if (current.some(slot => slot.id !== id && slot.platform === target.platform &&
    slot.businessProfileId === target.businessProfileId &&
    slot.accountRef?.toLowerCase() === bind.accountRef.toLowerCase())) {
    return { ok: false, code: 'duplicate_account' };
  }
  return {
    ok: true,
    slots: current.map(slot => slot.id === id ? {
      ...slot,
      accountRef: target.platform === 'flow' ? bind.accountRef.toLowerCase() : bind.accountRef,
      machine: bind.machine ?? slot.machine,
      profileRef: bind.profileRef ?? slot.profileRef,
      handle: bind.handle ?? slot.handle,
      lastErrorCode: undefined,
      updatedAt: now,
    } : slot),
  };
}

export { removeSlot };
