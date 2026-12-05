import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { mintConnectorToken } from '@/lib/connector-token';
import { installerScript } from '@/lib/connector-installer';

// A token is made only by a deliberate press in the dashboard (POST from the dashboard's own origin), never by
// opening a link: a link can be opened by a prefetch or a preview without anyone wanting a new installer.
export async function GET() {
  return Response.json({ code: 'use_dashboard_button' }, { status: 405, headers: { ...privateHeaders, allow: 'POST' } });
}

// "Pasang di VPS (Linux)": one command to paste into the VPS terminal, with a fresh connector token in it.
// A leading space keeps it out of the shell history on most setups.
// `?file=windows` ("Unduh pemasang Windows"): a .cmd file made for this server, with a fresh connector token inside.
export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  if (request.headers.get('origin') !== new URL(process.env.ASKO_PRIVATE_ORIGIN!).origin) return new Response(null, { status: 403, headers: privateHeaders });
  const origin = new URL(process.env.ASKO_PRIVATE_ORIGIN!).origin;
  const token = mintConnectorToken();
  if (new URL(request.url).searchParams.get('file') === 'windows') {
    return new Response(installerScript(process.env.ASKO_PRIVATE_ORIGIN!, token), { headers: { ...privateHeaders, 'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="Pasang-Asiko-Connector.cmd"' } });
  }
  const command = ` curl -fsSL -H "Authorization: Bearer ${token}" ${origin}/api/connector/install-script | bash -s -- --display :99`;
  return Response.json({ command }, { headers: privateHeaders });
}
