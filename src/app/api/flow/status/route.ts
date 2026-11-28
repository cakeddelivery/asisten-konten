import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { readConnectorStatus } from '@/lib/connector-jobs';

export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  const production = {
    requiresPcOn: true,
    message: 'Produksi video berjalan hanya saat PC dan AsKO Connector menyala. Antrean akan dilanjutkan otomatis saat PC dinyalakan.',
    queueResumesOnStartup: true,
  };
  const base = process.env.ASKO_FLOW_HOST_URL ?? 'http://127.0.0.1:8789';
  try {
    const response = await fetch(base + '/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    const data = await response.json();
    return Response.json({...data, production}, {status:response.status, headers:privateHeaders});
  } catch { /* No connector on this machine: use what the connector last reported (it may run on the owner's PC). */ }
  let reported: ReturnType<typeof readConnectorStatus>;
  try { reported = readConnectorStatus(); } catch { reported = undefined; }
  if (reported?.fresh) {
    return Response.json({...reported.status, production, reportedAt: reported.reportedAt, via: 'report'}, {headers:privateHeaders});
  }
  return Response.json({sessions:[], code:'flow_host_unavailable', lastReportAt: reported?.reportedAt ?? null}, {status:503, headers:privateHeaders});
}
