import { accessMode, authorizedHeaders, currentAccount, denied, privateHeaders } from '@/lib/private-access';
import { openProfileOf } from '@/lib/workspace-store';
import { readConnectorStatus } from '@/lib/connector-jobs';
import { postingStatus, productionQueue, schedulerState } from '@/lib/production-scheduler';
import { autopilotState } from '@/lib/autopilot';
import { serverBlockers } from '@/lib/production-health-server';
import { connectorFiles, connectorRelease, connectorVersion } from '@/lib/connector-bundle';
import { CONNECTOR_BRIEF_VERSION } from '@/lib/connector-brief';
import { webVersionInfo } from '@/lib/web-version-server';
import { azkaLaneEnabled } from '@/lib/render-lanes/azka';
import { azkaDailySceneCap, readAzkaLaneStatus } from '@/lib/render-lanes/azka-worker';
import { cachedAzkaAccountStatus } from '@/lib/render-lanes/azka-account-status';
import { join } from 'node:path';

function serverConnectorBundle() {
  try {
    const files = connectorFiles(join(process.cwd(), 'connector'));
    return { release: connectorRelease(files), hash: connectorVersion(files), briefVersion: CONNECTOR_BRIEF_VERSION };
  } catch { return { release: null, hash: null, briefVersion: CONNECTOR_BRIEF_VERSION }; }
}

export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const production = {
    // PC-first, VPS fallback: production runs on whichever connector
    // machine reports fresh; the PC does not have to stay on.
    requiresPcOn: false,
    message: 'Produksi berjalan di mesin connector yang menyala: PC diutamakan bila segar/siap, VPS mengambil antrean otomatis bila PC mati.',
    queueResumesOnStartup: true,
  };
  // Where every upcoming video stands (queued, rendering, ready, or why it is not queued).
  // Only the videos of the business profile open in this dashboard: another profile's errors are not shown here.
  let profile: string | undefined;
  try { const account = currentAccount(request.headers); profile = account ? openProfileOf(account) : undefined; } catch { profile = undefined; }
  let queue: ReturnType<typeof productionQueue> = [];
  try { queue = productionQueue(Date.now(), profile); } catch { /* the status chip still works without it */ }
  const scheduler = { lastRun: schedulerState.lastRun, error: schedulerState.error };
  let posting: ReturnType<typeof postingStatus>;
  try { posting = postingStatus(profile); } catch { posting = undefined; }
  const autopilot = { ...autopilotState };
  // Lane azka: popup status hanya menampilkan lane ini + connector
  // posting segar saat aktif (lib/azka-status-view).
  const azka = azkaLaneEnabled() ? await (async () => {
    const lane = readAzkaLaneStatus();
    const todayScenes = lane?.todayScenes ?? 0;
    const dailyCap = azkaDailySceneCap();
    const capacityLeftScenes = Math.max(0, dailyCap - todayScenes);
    return { enabled: true, healthy: lane?.healthy ?? false,
      detail: lane?.detail ?? 'Worker lane azka belum melapor sejak server menyala.',
      updatedAt: lane?.updatedAt ?? 0, todayScenes, dailyCap, capacityLeftScenes,
      // Perkiraan kasar: 1 video minimal 3 scene (kombinasi clip azka).
      estimatedVideosLeft: Math.floor(capacityLeftScenes / 3),
      // Paket/sisa masa/sibuk/hari ini dari API resmi azka, cache 45 dtk.
      account: await cachedAzkaAccountStatus() };
  })() : undefined;
  const base = process.env.ASKO_FLOW_HOST_URL ?? 'http://127.0.0.1:8789';
  try {
    const response = await fetch(base + '/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    const data = await response.json();
    const health = safeHealth({ live: data, queue, profile });
    return Response.json({...data, production, queue, scheduler, autopilot, health, posting, azka, connectorBundle: serverConnectorBundle(), webVersion: webVersionInfo()}, {status:response.status, headers:privateHeaders});
  } catch { /* No connector on this machine: use what the connector last reported (it may run on the owner's PC). */ }
  let reported: ReturnType<typeof readConnectorStatus>;
  try { reported = readConnectorStatus(); } catch { reported = undefined; }
  // What stops production right now (PC off before a due video, no Flow credit, a stopped post...).
  const health = safeHealth({ queue, profile });
  if (reported?.fresh) {
    return Response.json({...reported.status, production, queue, scheduler, autopilot, health, posting, azka, connectorBundle: serverConnectorBundle(), webVersion: webVersionInfo(), reportedAt: reported.reportedAt, via: 'report'}, {headers:privateHeaders});
  }
  // The body still carries the queue, so the dashboard can say which videos are waiting for the PC.
  return Response.json({sessions:[], code:'flow_host_unavailable', lastReportAt: reported?.reportedAt ?? null, production, queue, scheduler, autopilot, health, posting, azka, connectorBundle: serverConnectorBundle(), webVersion: webVersionInfo(), machines: (reported?.status as { machines?: unknown[] } | undefined)?.machines ?? []}, {status:503, headers:privateHeaders});
}

function safeHealth(options: Parameters<typeof serverBlockers>[1]) {
  try { return serverBlockers(Date.now(), options); } catch { return []; }
}
