import { sanitizeMachineName, type ConnectorResources } from './connector-resources';
import { CONNECTOR_BRIEF_RELEASE, CONNECTOR_BRIEF_VERSION } from './connector-brief';
import { FLOW_BALANCE_FRESH_MS } from './flow-credit-summary';

// Optional machine preference for connector claims. Example:
// ASIKO_CONNECTOR_MACHINE_PRIORITY=DESKTOP-TU2JAL8,VM-18-187-ubuntu
// Unset/empty keeps the legacy first-come behaviour exactly. This only
// defers a lower-priority claim while a higher-priority machine has a fresh
// report and is actually ready for that kind of work; it never moves a job
// that is already claimed (leases/affinity stay authoritative).
export function connectorMachinePriority(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of (env.ASIKO_CONNECTOR_MACHINE_PRIORITY ?? '').split(',')) {
    const machine = sanitizeMachineName(part);
    if (!machine) continue;
    const key = machine.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(machine);
    if (out.length >= 10) break;
  }
  return out;
}

export type ConnectorMachineReport = {
  machine: string;
  fresh: boolean;
  release?: number;
  briefVersion?: string;
  profiles?: Record<string, unknown>[];
  tiktok?: { username?: unknown }[];
  worker?: {
    running?: boolean; configured?: boolean; renderer?: boolean;
    busy?: boolean; posting?: boolean; controlling?: boolean; maintenance?: boolean;
  };
  resources?: ConnectorResources;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};

/** A machine on an old brief must never block or steal work from a
 * brief-active machine (Desktop 2026121910 vs VPS 2026122002,
 * 2026-12-20): its report may look ready, but it cannot do proof/QC
 * the current brief requires. Unknown release = not brief-active. */
export function machineBriefActive(report: ConnectorMachineReport): boolean {
  return report.briefVersion === CONNECTOR_BRIEF_VERSION
    || (typeof report.release === 'number' && report.release >= CONNECTOR_BRIEF_RELEASE);
}

function baseReady(report: ConnectorMachineReport): boolean {
  const worker = report.worker;
  if (!report.fresh || !worker?.running || !worker.configured) return false;
  if (worker.busy || worker.posting || worker.controlling || worker.maintenance) return false;
  // Resource guard: a held or stale snapshot cannot vouch for readiness.
  // Older connectors without resources keep working (undefined = no hold).
  if (report.resources?.held || report.resources?.stale) return false;
  return true;
}

// Locked brief default render: 360p 10 detik = 20 kredit. A machine
// whose freshest account holds 5 credits is NOT ready to render that
// job and must not block a fallback/Desktop that can pay, nor be
// counted siap render (2026-12-21 Mukena Selasa saldo 5, 0 siap).
export const RENDER_CREDITS_NEEDED = 20;
function flowAccountReady(account: Record<string, unknown>,
  creditsNeeded = RENDER_CREDITS_NEEDED): boolean {
  if (typeof account.account !== 'string' || !account.account.includes('@')) return false;
  if (account.gate || account.problem || account.resting === true) return false;
  if (typeof account.restingUntil === 'number' && account.restingUntil > Date.now()) return false;
  // Ready means a known positive balance read recently. creditsReadAt
  // arrives as an ISO string from the connector (older reports used epoch
  // ms): both parse, and a missing/stale/future read time never counts as
  // ready — otherwise a PC with a stale balance blocks the VPS fallback
  // forever while the PC itself cannot claim (audit 2026-12-17).
  if (typeof account.credits !== 'number' || account.credits < creditsNeeded) return false;
  const raw = account.creditsReadAt;
  const readAt = typeof raw === 'number' ? raw
    : typeof raw === 'string' ? Date.parse(raw) : NaN;
  // Same freshness window as the credit summary (20 menit): a 6-minute
  // old live read is still fresh, it must not flip readiness off.
  return Number.isFinite(readAt) && Math.abs(Date.now() - readAt) <= FLOW_BALANCE_FRESH_MS;
}

export function machineReadyForRender(report: ConnectorMachineReport,
  creditsNeeded = RENDER_CREDITS_NEEDED): boolean {
  if (!baseReady(report) || !report.worker?.renderer) return false;
  return (report.profiles ?? []).some(profile => {
    const status = String(profile.status ?? '').toUpperCase();
    if (status === 'DISCONNECTED' || status === 'NEEDS_LOGIN') return false;
    const accounts = Array.isArray(profile.accounts) ? profile.accounts.map(record) : [];
    if (accounts.length) return accounts.some(account => flowAccountReady(account, creditsNeeded));
    return flowAccountReady(profile, creditsNeeded);
  });
}

/**
 * Ready to draw a 0-credit storyboard still (audit 2026-12-21): images
 * cost no Flow credits, so a video balance must NOT gate the storyboard
 * claim — a machine whose accounts all read 0/unread can still draw,
 * and the claim priority used to park it behind a "ready to render"
 * machine that was busy, starving Mukena scenes. What still gates: the
 * worker/renderer is up, not busy/held, and some window is signed in
 * with an account that is not problem/age-gated/resting.
 */
export function machineReadyForStoryboard(report: ConnectorMachineReport): boolean {
  if (!baseReady(report) || !report.worker?.renderer) return false;
  return (report.profiles ?? []).some(profile => {
    const status = String(profile.status ?? '').toUpperCase();
    if (status === 'DISCONNECTED' || status === 'NEEDS_LOGIN' || status === 'NO_ACCOUNT_BUTTON') return false;
    const accounts = Array.isArray(profile.accounts) ? profile.accounts.map(record) : [];
    const candidates = accounts.length ? accounts
      : typeof profile.account === 'string' && profile.account.includes('@') ? [profile] : [];
    return candidates.some(account =>
      typeof account.account === 'string' && account.account.includes('@') &&
      !account.gate && !account.problem && account.resting !== true &&
      !(typeof account.restingUntil === 'number' && account.restingUntil > Date.now()));
  });
}

export function machineReadyForPost(
  report: ConnectorMachineReport,
  usernames: string[],
): boolean {
  if (!baseReady(report)) return false;
  const wanted = new Set(usernames.map(name => name.trim().toLowerCase()).filter(Boolean));
  if (!wanted.size) return false;
  const listed = (report.tiktok ?? []).some(entry =>
    typeof entry.username === 'string' && wanted.has(entry.username.trim().toLowerCase()));
  if (listed) return true;
  return (report.profiles ?? []).some(profile => {
    const tiktok = record(profile.tiktok);
    return tiktok.loggedIn === true && typeof tiktok.username === 'string' &&
      wanted.has(tiktok.username.trim().toLowerCase());
  });
}

/**
 * The higher-priority machine that should get this claim first, if any.
 * `ready` is evaluated per report so render/post affinity is respected:
 * a preferred machine that cannot serve this account never blocks fallback.
 */
export function higherPriorityReports(
  claimant: string | undefined,
  reports: ConnectorMachineReport[],
  ready: (report: ConnectorMachineReport) => boolean,
  env: Record<string, string | undefined> = process.env,
): ConnectorMachineReport[] {
  const priority = connectorMachinePriority(env);
  if (priority.length < 2) return [];
  const rank = (machine: string | undefined) => {
    if (!machine) return Number.POSITIVE_INFINITY;
    const index = priority.findIndex(item => item.toLowerCase() === machine.toLowerCase());
    return index < 0 ? Number.POSITIVE_INFINITY : index;
  };
  const claimantRank = rank(claimant ? sanitizeMachineName(claimant) : undefined);
  if (claimantRank === 0) return [];
  return reports
    .filter(report => rank(report.machine) < claimantRank && machineBriefActive(report) && ready(report))
    .sort((a, b) => rank(a.machine) - rank(b.machine));
}

export function higherPriorityMachine(
  claimant: string | undefined,
  reports: ConnectorMachineReport[],
  ready: (report: ConnectorMachineReport) => boolean,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return higherPriorityReports(claimant, reports, ready, env)[0]?.machine;
}

// PC-first is a preference, never a lock: a higher-priority machine that
// looks ready in its report but never actually claims (its local guard
// holds it, its tick is stuck rendering, its TikTok window is not the
// one offering the account) must not starve the VPS fallback forever
// (2026-12-19: Sepatu's retry sat unclaimed while both machines looked
// ready). Claims are atomic, so letting the lower-priority machine try
// after this wait cannot double-claim a job.
export const PRIORITY_WAIT_MAX_MS = 3 * 60_000;
export function priorityWaitDecision(
  waits: Map<string, number>, key: string, higherMachine: string | undefined,
  now = Date.now(), maxMs = PRIORITY_WAIT_MAX_MS,
): boolean {
  if (!higherMachine) { waits.delete(key); return false; }
  const since = waits.get(key);
  if (since === undefined) { waits.set(key, now); return true; }
  // Released window (stored as a future timestamp): the wait already
  // expired once, so claims of every kind proceed for one more window
  // instead of each kind restarting its own 3-minute starvation clock.
  if (since > now) return false;
  if (now - since >= maxMs) { waits.set(key, now + 10 * 60_000); return false; }
  return true;
}
