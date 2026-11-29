import { join } from 'node:path';
import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { connectorFiles, tarGz } from '@/lib/connector-bundle';

// The connector's files, fetched by the Windows installer (and by the connector itself when it updates).
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const body = tarGz(connectorFiles(join(process.cwd(), 'connector')));
  return new Response(new Uint8Array(body), { headers: { ...privateHeaders, 'content-type': 'application/gzip',
    'content-disposition': 'attachment; filename="asiko-connector.tgz"' } });
}
