import { productionBlockers, type Blocker } from './production-health';
import { productionQueue, schedulerState, workspaceFacts, type QueueItem } from './production-scheduler';
import { readConnectorStatus } from './connector-jobs';
import { autopilotState } from './autopilot';
import { listShopConnections } from './tiktok-shop';
import { latestBackup } from './db-backup';
import { plans } from './plans';

type Profile = { credits?: number | null; account?: string | null; accounts?: { credits?: number | null }[] };
type Status = { profiles?: Profile[]; worker?: { lastError?: string | null } };
// Every Google Flow account in a connector status, with its balance (null when not read).
export function creditsOf(status: Status | undefined) {
  if (!status?.profiles) return undefined;
  return status.profiles.flatMap(profile => profile.accounts?.length
    ? profile.accounts.map(item => typeof item.credits === 'number' ? item.credits : null)
    : profile.account ? [typeof profile.credits === 'number' ? profile.credits : null] : []);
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
    autopilotProblems: autopilotState.problems,
    drafts: facts ? { count: facts.draftCount, cap: Math.max(...plans.map(plan => plan.videos)) } : undefined,
    shop: listShopConnections().filter(item => creators.has(item.openId)).map(item => ({ username: item.username, refreshUntil: item.refreshUntil })),
    cartGaps: facts?.cartGaps,
    cartless: facts?.cartless,
    backupAt: (() => { try { return latestBackup()?.at ?? null; } catch { return undefined; } })(),
    upSince: Date.now() - process.uptime() * 1000,
  });
}
