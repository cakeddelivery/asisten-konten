import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { CONNECTOR_TOKEN_PREFIX, connectorTokenValid } from '@/lib/connector-token';
import { linuxInstallerScript } from '@/lib/connector-installer';

// The Linux installer, fetched by the VPS with its connector token:
//   curl -fsSL -H "Authorization: Bearer <token>" <origin>/api/connector/install-script | bash -s -- --display :99
// The script carries the same token, so the connector signs in with it.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  const header = request.headers.get('authorization');
  if (!connectorTokenValid(header)) return denied(401);
  const token = header!.slice('Bearer '.length);
  if (!token.startsWith(CONNECTOR_TOKEN_PREFIX)) return denied(401);
  return new Response(linuxInstallerScript(process.env.ASKO_PRIVATE_ORIGIN!, token), { headers: { ...privateHeaders, 'content-type': 'text/x-shellscript; charset=utf-8' } });
}
