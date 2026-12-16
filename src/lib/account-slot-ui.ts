// Pure display helpers for the Akun Terhubung page. Kept separate from the
// React component so the wording, limits, and screen links can be unit-tested
// without a browser. Nothing here handles a cookie/session value.

export type SlotUiStatus = 'siap' | 'perlu_login' | 'kedaluwarsa' | 'terputus' | 'kredit_belum_terbaca';

export const slotStatusLabel: Record<SlotUiStatus, string> = {
  siap: 'Siap',
  perlu_login: 'Perlu login',
  kedaluwarsa: 'Perlu dihubungkan ulang',
  terputus: 'Connector terputus',
  kredit_belum_terbaca: 'Kredit belum terbaca',
};

export const slotStatusTone: Record<SlotUiStatus, 'ok' | 'warn' | 'bad'> = {
  siap: 'ok',
  perlu_login: 'warn',
  kedaluwarsa: 'warn',
  terputus: 'bad',
  kredit_belum_terbaca: 'warn',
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

/**
 * The real connector-screen destination for a slot, or undefined when the
 * viewer may not open that screen or no machine is known yet. Never invent a
 * link: without a machine the page explains the next step instead.
 */
export function slotScreenHref(
  slot: { platform: 'flow' | 'tiktok'; machine?: string; liveMachine?: string },
  canOpenScreen: boolean,
): string | undefined {
  const machine = slot.liveMachine ?? slot.machine;
  if (!canOpenScreen || !machine) return undefined;
  return `/dashboard/layar?machine=${encodeURIComponent(machine)}&for=${slot.platform}`;
}

export function slotScreenLabel(status: SlotUiStatus): string {
  return status === 'perlu_login' || status === 'kedaluwarsa' ? 'Hubungkan ulang' : 'Buka layar';
}
