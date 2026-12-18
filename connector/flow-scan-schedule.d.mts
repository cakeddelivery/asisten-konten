export const FLOW_SCAN_EVERY_MS: number;
export const FLOW_SCAN_RETRY_MS: number;
export const FLOW_BALANCE_FRESH_MS: number;
export const FLOW_SCAN_STAGGER_MAX_MS: number;
export function flowScanEveryMs(env?: Record<string, string | undefined>): number;
export function flowScanStaggerMs(machineName?: string): number;
export type FlowScanDecision = {
  action: 'scan' | 'active-only' | 'wait' | 'idle';
  due: boolean;
  reason: string | null;
  retryMs: number;
  nextAt: number;
  everyMs: number;
};
export function flowScanDecision(input?: {
  now?: number; lastScanAt?: number; everyMs?: number; staggerMs?: number;
  held?: boolean; swapOnlyHeld?: boolean;
  rendering?: boolean; posting?: boolean; controlling?: boolean;
  maintenanceBusy?: boolean; scanning?: boolean;
}): FlowScanDecision;
export function oldestBalanceReadAt(
  accounts?: { creditsReadAt?: string | null }[],
): number | null;
