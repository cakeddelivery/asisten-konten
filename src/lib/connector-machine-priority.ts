import { sanitizeMachineName, type ConnectorResources } from './connector-resources';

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
  profiles?: Record<string, unknown>[];
  tiktok?: { username?: unknown }[];
  worker?: {
    running?: boolean; configured?: boolean; renderer?: boolean;
    busy?: boolean; posting?: boolean; controlling?: boolean;
  };
  resources?: ConnectorResources;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};

function baseReady(report: ConnectorMachineReport): boolean {
  const worker = report.worker;
  if (!report.fresh || !worker?.running || !worker.configured) return false;
  if (worker.busy || worker.posting || worker.controlling) return false;
  // Resource guard: a held or stale snapshot cannot vouch for readiness.
  // Older connectors without resources keep working (undefined = no hold).
  if (report.resources?.held || report.resources?.stale) return false;
  return true;
}

function flowAccountReady(account: Record<string, unknown>): boolean {
  if (typeof account.account !== 'string' || !account.account.includes('@')) return false;
  if (account.gate || account.problem || account.resting === true) return false;
  if (typeof account.restingUntil === 'number' && account.restingUntil > Date.now()) return false;
  // Ready means a known positive balance; when the read time is reported it
  // must be fresh (5 min, same as slot status) so a stale balance never
  // blocks fallback to another machine.
  if (typeof account.credits !== 'number' || account.credits <= 0) return false;
  const readAt = account.creditsReadAt;
  return typeof readAt !== 'number' || Date.now() - readAt <= 5 * 60_000;
}

export function machineReadyForRender(report: ConnectorMachineReport): boolean {
  if (!baseReady(report) || !report.worker?.renderer) return false;
  return (report.profiles ?? []).some(profile => {
    const status = String(profile.status ?? '').toUpperCase();
    if (status === 'DISCONNECTED' || status === 'NEEDS_LOGIN') return false;
    const accounts = Array.isArray(profile.accounts) ? profile.accounts.map(record) : [];
    if (accounts.length) return accounts.some(flowAccountReady);
    return flowAccountReady(profile);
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
    .filter(report => rank(report.machine) < claimantRank && ready(report))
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
