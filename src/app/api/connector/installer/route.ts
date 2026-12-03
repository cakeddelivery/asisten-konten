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

// "Pasang di VPS (Linux)": one command to paste into the VPS terminal, with a fresh connector token in it.
// A leading space keeps it out of the shell history on most setups.
export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return new Response(null, { status: 403, headers: privateHeaders });
  const origin = new URL(process.env.ASKO_PRIVATE_ORIGIN!).origin;
  const token = mintConnectorToken();
  const command = ` curl -fsSL -H "Authorization: Bearer ${token}" ${origin}/api/connector/install-script | bash -s -- --display :99`;
  return Response.json({ command }, { headers: privateHeaders });
}
