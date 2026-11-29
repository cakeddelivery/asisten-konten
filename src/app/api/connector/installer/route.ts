import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { mintConnectorToken } from '@/lib/connector-token';
import { installerScript } from '@/lib/connector-installer';

// "Pasang connector di PC ini": a .cmd file made for this server, with a fresh connector token inside.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const script = installerScript(process.env.ASKO_PRIVATE_ORIGIN!, mintConnectorToken());
  return new Response(script, { headers: { ...privateHeaders, 'content-type': 'application/octet-stream',
    'content-disposition': 'attachment; filename="Pasang-Asiko-Connector.cmd"' } });
}
