// Pure display helpers for the Akun Terhubung page. Kept separate from the
// React component so the wording, limits, and screen links can be unit-tested
// without a browser. Nothing here handles a cookie/session value.

export type SlotUiStatus =
  | 'siap' | 'perlu_login' | 'kedaluwarsa' | 'terputus' | 'kredit_belum_terbaca'
  | 'saldo_habis' | 'saldo_menipis' | 'tidak_bisa_posting' | 'tidak_ditampilkan';

export const slotStatusLabel: Record<SlotUiStatus, string> = {
  siap: 'Siap',
  perlu_login: 'Perlu login',
  kedaluwarsa: 'Perlu dihubungkan ulang',
  terputus: 'Connector terputus',
  kredit_belum_terbaca: 'Kredit belum terbaca',
  saldo_habis: 'Saldo habis',
  saldo_menipis: 'Saldo menipis',
  tidak_bisa_posting: 'Belum bisa posting',
  tidak_ditampilkan: 'Status tidak ditampilkan',
};

export const slotStatusTone: Record<SlotUiStatus, 'ok' | 'warn' | 'bad'> = {
  siap: 'ok',
  perlu_login: 'warn',
  kedaluwarsa: 'warn',
  terputus: 'bad',
  kredit_belum_terbaca: 'warn',
  saldo_habis: 'bad',
  saldo_menipis: 'warn',
  tidak_bisa_posting: 'warn',
  tidak_ditampilkan: 'warn',
};

export type SlotLimitView = { used: number; limit: number | null };

/** Remaining slots, or null when the plan has no written limit. */
export function remainingSlots(view: SlotLimitView): number | null {
  return view.limit === null ? null : Math.max(0, view.limit - view.used);
}

export function limitText(platformLabel: string, view: SlotLimitView): string {
  const remaining = remainingSlots(view);
  return remaining === null
    ? `${platformLabel}: ${view.used} slot terpakai · tanpa batas paket`
    : `${platformLabel}: ${view.used} dari ${view.limit} slot terpakai · sisa ${remaining}`;
}

export function canAddSlot(view: SlotLimitView): boolean {
  const remaining = remainingSlots(view);
  return remaining === null || remaining > 0;
}

export type SlotMachineView = { machine: string; fresh: boolean; screen?: boolean };

/**
 * The real connector-screen destination for a slot, or undefined when the
 * viewer may not open that screen, no machine is known, or that machine is
 * not freshly reporting with a screen. A stale or screen-less machine must
 * never produce a link: opening it could land on another machine's Chrome.
 * Never invent a link either: without one the page explains the next step.
 */
export function slotScreenHref(
  slot: { platform: 'flow' | 'tiktok'; machine?: string; liveMachine?: string },
  canOpenScreen: boolean,
  machines: readonly SlotMachineView[] = [],
): string | undefined {
  const machine = slot.liveMachine ?? slot.machine;
  if (!canOpenScreen || !machine) return undefined;
  const known = machines.find(item => item.machine === machine);
  if (!known?.fresh || known.screen !== true) return undefined;
  return `/dashboard/layar?machine=${encodeURIComponent(machine)}&for=${slot.platform}`;
}

export function slotScreenLabel(status: SlotUiStatus): string {
  return status === 'perlu_login' || status === 'kedaluwarsa' ? 'Hubungkan ulang' : 'Buka layar';
}

/**
 * What the card may say about a Flow balance, honestly separated:
 * - live: read from the connector just now (readAt is that report's time);
 * - unread: the connector could not read it now; any stored number is only
 *   the last known balance and must be labelled as such, never as current;
 * - last-known: no live read in this view (e.g. connector disconnected);
 * - none: never read.
 */
export type SlotCreditView =
  | { kind: 'live'; credits: number; readAt?: string }
  | { kind: 'unread'; lastKnown?: number; lastReadAt?: string }
  | { kind: 'last-known'; credits: number; readAt?: string }
  | { kind: 'none' };

export function slotCreditView(slot: {
  liveCredits?: number | null; credits?: number; creditsReadAt?: string;
}): SlotCreditView {
  if (typeof slot.liveCredits === 'number') {
    return { kind: 'live', credits: slot.liveCredits, readAt: slot.creditsReadAt };
  }
  if (slot.liveCredits === null) {
    return { kind: 'unread', lastKnown: slot.credits, lastReadAt: slot.creditsReadAt };
  }
  if (typeof slot.credits === 'number') {
    return { kind: 'last-known', credits: slot.credits, readAt: slot.creditsReadAt };
  }
  return { kind: 'none' };
}

/**
 * The fallback choice belongs to the active Flow slot only: it is the active
 * slot's permission to use another account when its own readable balance is
 * not enough. Showing the checkbox on inactive slots promised control that
 * does nothing until that slot is activated.
 */
export function fallbackControlVisible(slot: { platform: 'flow' | 'tiktok'; active: boolean }): boolean {
  return slot.platform === 'flow' && slot.active;
}
