import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { readConnectorStatus } from '@/lib/connector-jobs';
import { productionQueue, schedulerState } from '@/lib/production-scheduler';
import { autopilotState } from '@/lib/autopilot';

export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const production = {
    requiresPcOn: true,
    message: 'Produksi video berjalan hanya saat PC dan Asiko Connector menyala. Antrean akan dilanjutkan otomatis saat PC dinyalakan.',
    queueResumesOnStartup: true,
  };
  // Where every upcoming video stands (queued, rendering, ready, or why it is not queued).
  let queue: ReturnType<typeof productionQueue> = [];
  try { queue = productionQueue(); } catch { /* the status chip still works without it */ }
  const scheduler = { lastRun: schedulerState.lastRun, error: schedulerState.error };
  const autopilot = { ...autopilotState };
  const base = process.env.ASKO_FLOW_HOST_URL ?? 'http://127.0.0.1:8789';
  try {
    const response = await fetch(base + '/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    const data = await response.json();
    return Response.json({...data, production, queue, scheduler, autopilot}, {status:response.status, headers:privateHeaders});
  } catch { /* No connector on this machine: use what the connector last reported (it may run on the owner's PC). */ }
  let reported: ReturnType<typeof readConnectorStatus>;
  try { reported = readConnectorStatus(); } catch { reported = undefined; }
  if (reported?.fresh) {
    return Response.json({...reported.status, production, queue, scheduler, autopilot, reportedAt: reported.reportedAt, via: 'report'}, {headers:privateHeaders});
  }
  // The body still carries the queue, so the dashboard can say which videos are waiting for the PC.
  return Response.json({sessions:[], code:'flow_host_unavailable', lastReportAt: reported?.reportedAt ?? null, production, queue, scheduler, autopilot}, {status:503, headers:privateHeaders});
}
