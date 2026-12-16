import { join } from 'node:path';
import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { connectorFiles, connectorRelease, connectorVersion, tarGz } from '@/lib/connector-bundle';

// The connector's files, fetched by the Windows installer (and by the connector itself when it updates).
// ?version=1 answers only the bundle's version + release, which the connector's maintenance compares with its own.
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const files = connectorFiles(join(process.cwd(), 'connector'));
  if (new URL(request.url).searchParams.has('version')) return Response.json({ version: connectorVersion(files), release: connectorRelease(files) }, { headers: privateHeaders });
  const body = tarGz(files);
  return new Response(new Uint8Array(body), { headers: { ...privateHeaders, 'content-type': 'application/gzip',
    'content-disposition': 'attachment; filename="asiko-connector.tgz"' } });
}
