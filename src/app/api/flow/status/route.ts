import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';

export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  const base = process.env.ASKO_FLOW_HOST_URL ?? 'http://127.0.0.1:8789';
  try {
    const response = await fetch(base + '/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    const data = await response.json();
    return Response.json({
      ...data,
      production: {
        requiresPcOn: true,
        message: 'Produksi video berjalan hanya saat PC dan AsKO Connector menyala. Antrean akan dilanjutkan otomatis saat PC dinyalakan.',
        queueResumesOnStartup: true,
      },
    }, {status:response.status, headers:privateHeaders});
  } catch {
    return Response.json({sessions:[], code:'flow_host_unavailable'}, {status:503, headers:privateHeaders});
  }
}
