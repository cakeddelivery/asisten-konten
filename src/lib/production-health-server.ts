import { productionBlockers, type Blocker } from './production-health';
import { WINDOW_FRESH_MS, productionQueue, schedulerState, workspaceFacts, type QueueItem } from './production-scheduler';
import { readConnectorStatus } from './connector-jobs';
import { autopilotState } from './autopilot';
import { listShopConnections } from './tiktok-shop';
import { latestBackup } from './db-backup';
import { plans } from './plans';
import { browserAccount, browserAccountId } from './browser-tiktok';
import { serverMaintenanceReport } from './server-maintenance';
import type { MaintenanceReport } from './production-health';
import { flowCreditSummary, type FlowCreditProfileLike } from './flow-credit-summary';
import { azkaLaneEnabled } from './render-lanes/azka';
import { readAzkaLaneStatus } from './render-lanes/azka-worker';

type Profile = FlowCreditProfileLike;
type Signed = { kind?: unknown; account?: unknown; machine?: unknown; since?: unknown };
type Status = { profiles?: Profile[]; worker?: { lastError?: string | null }; signedOut?: Signed[]; maintenance?: unknown };
const SIGNED_OUT_FORGET_MS = 3 * 24 * 3600_000;
// The accounts a connector says were signed out of a window, without those still signed in somewhere else (the same
// TikTok account in another machine's window, the same Google account in another Flow window) and without old ones.
export function signedOutOf(status: Status | undefined, now: number, tiktokSeen: (username: string) => boolean) {
  const flowHere = new Set((status?.profiles ?? []).flatMap(profile => [profile.account, ...(profile.accounts ?? []).map(item => (item as { account?: string | null }).account)])
    .filter((value): value is string => typeof value === 'string').map(value => value.toLowerCase()));
  const seen = new Set<string>();
  return (Array.isArray(status?.signedOut) ? status.signedOut : []).flatMap(item => {
    const kind: 'tiktok' | 'flow' | undefined = item.kind === 'tiktok' || item.kind === 'flow' ? item.kind : undefined;
    const account = typeof item.account === 'string' ? item.account.replace(/^@/, '').trim().slice(0, 120) : '';
    if (!kind || !account || !/^[\w.@+-]+$/.test(account)) return [];
    const since = typeof item.since === 'string' ? item.since : undefined;
    if (since && now - Date.parse(since) > SIGNED_OUT_FORGET_MS) return [];
    if (kind === 'flow' ? flowHere.has(account.toLowerCase()) : tiktokSeen(account)) return [];
    if (seen.has(kind + account.toLowerCase())) return [];
    seen.add(kind + account.toLowerCase());
    return [{ kind, account, since, machine: typeof item.machine === 'string' ? item.machine.slice(0, 60) : undefined }];
  });
}
// The maintenance reports in a connector status: one per machine (a single machine's own report is not a list yet).
export function maintenanceOf(status: Status | undefined): MaintenanceReport[] {
  const value = status?.maintenance;
  const list = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
  const items = (raw: unknown) => (Array.isArray(raw) ? raw : []).filter((item): item is MaintenanceReport['events'] extends (infer T)[] | undefined ? T : never =>
    !!item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' && ['ok', 'repaired', 'adapted', 'failed'].includes(String((item as { state?: unknown }).state)))
    // Word-boundary trim: a note cut mid-word ("tombol New projec") reads as
    // broken UI (audit 2026-12-18).
    .slice(0, 40).map(item => ({ ...item, id: String(item.id).slice(0, 80), label: String(item.label ?? '').slice(0, 80),
      note: (() => { const text = String(item.note ?? '').trim(); if (text.length <= 600) return text; const cut = text.slice(0, 600); return cut.slice(0, cut.lastIndexOf(' ')) + '…'; })() }));
  return list.filter(report => report && typeof report === 'object').slice(0, 10).map(report => {
    const value = report as { machine?: unknown; at?: unknown; items?: unknown; events?: unknown };
    return { machine: typeof value.machine === 'string' ? value.machine : undefined, at: typeof value.at === 'string' ? value.at : null, items: items(value.items), events: items(value.events) };
  });
}
// Every Google Flow account in a connector status, with its balance (null
// when not read fresh): one entry per account, through the same shared
// predicate the Beranda/CCTV/Settings panels count with
// (lib/flow-credit-summary). This used to count duplicates per window and
// a legacy profile balance with no read time as known credit, while the
// panels judged the same status differently (audit 2026-12-19).
export function creditsOf(status: Status | undefined, now = Date.now()) {
  if (!status?.profiles) return undefined;
  return flowCreditSummary(status.profiles, now).accounts.map(item => item.credits);
}

// The production health of the owner's workspace, from the server's own records. `live`: a connector status read
// just now (the connector runs on this machine); otherwise the latest report of a connector elsewhere is used.
// `profile`: the dashboard of one business profile sees that profile's videos only (the PC, Flow and the scheduler
// are shared by all profiles, so those blockers stay); the owner's phone is told about every profile.
export function serverBlockers(now = Date.now(), options: { live?: Status; queue?: QueueItem[]; profile?: string } = {}): Blocker[] {
  let queue = options.queue;
  if (!queue) { try { queue = productionQueue(now, options.profile); } catch { queue = []; } }
  let reported: ReturnType<typeof readConnectorStatus>;
  try { reported = readConnectorStatus(now); } catch { reported = undefined; }
  const status = options.live ?? (reported?.fresh ? reported.status as Status : undefined);
  let facts: ReturnType<typeof workspaceFacts>;
  try { facts = workspaceFacts(now, options.profile); } catch { facts = undefined; }
  const creators = new Set(facts?.shopCreators ?? []);
  return productionBlockers({
    now, queue,
    lastReportAt: options.live ? now : reported?.reportedAt ?? null,
    credits: creditsOf(status),
    workerError: status?.worker?.lastError ?? null,
    scheduler: { lastRun: schedulerState.lastRun, error: schedulerState.error },
    autopilotProblems: Object.fromEntries(Object.entries(autopilotState.problems).filter(([accountId]) => {
      if (!options.profile) return true;
      const diagnostic = autopilotState.diagnostics?.[accountId];
      const profile = facts?.businessProfiles.find(item => item.id === options.profile);
      return !!profile && !!diagnostic && (diagnostic.account === profile.account || diagnostic.profiles.some(name => name === profile.name || name.startsWith(profile.name + ' (')));
    })),
    autopilotDiagnostics: autopilotState.diagnostics,
    drafts: facts ? { count: facts.draftCount, cap: Math.max(...plans.map(plan => plan.videos)) } : undefined,
    shop: listShopConnections().filter(item => creators.has(item.openId)).flatMap(item =>
      (facts?.shopProfiles.filter(profile => profile.creatorId === item.openId) ?? [{ profileId: undefined, profileName: undefined, account: undefined }])
        .filter(profile => !options.profile || profile.profileId === options.profile)
        .map(profile => ({ username: item.username, refreshUntil: item.refreshUntil, ...profile }))),
    cartGaps: facts?.cartGaps,
    cartless: facts?.cartless,
    backupAt: (() => { try { return latestBackup()?.at ?? null; } catch { return undefined; } })(),
    upSince: Date.now() - process.uptime() * 1000,
    maintenance: [...maintenanceOf(status), ...(serverMaintenanceReport() ? [serverMaintenanceReport()!] : [])],
    azka: azkaLaneEnabled() ? (() => { const lane = readAzkaLaneStatus();
      return { enabled: true, healthy: lane?.healthy ?? false,
        detail: lane?.detail ?? 'Worker lane azka belum melapor sejak server menyala.',
        updatedAt: lane?.updatedAt ?? 0, todayScenes: lane?.todayScenes ?? 0 }; })() : undefined,
    signedOut: signedOutOf(status, now, username => {
      try { const seen = browserAccount(browserAccountId(username)); return !!seen && now - seen.seenAt <= WINDOW_FRESH_MS; } catch { return false; }
    }).flatMap(item => {
      if (item.kind !== 'tiktok') return [item];
      const profiles = (facts?.businessProfiles ?? []).filter(profile => profile.account?.toLowerCase() === '@' + item.account.toLowerCase());
      const scoped = profiles.length ? profiles.map(profile => ({ ...item, profileId: profile.id, profileName: profile.name })) : [item];
      return scoped.filter(profile => !options.profile || ('profileId' in profile && profile.profileId === options.profile));
    }),
  });
}
