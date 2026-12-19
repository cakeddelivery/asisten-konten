import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { readConnectorStatus } from '@/lib/connector-jobs';
import { parseInput, queueInput, readFrame, validMachine } from '@/lib/remote-screen';
import { webVersionInfo } from '@/lib/web-version-server';

// The dashboard's side of "Layar connector" (see remote-screen.ts). Owner only.
// GET            the connector machines that reported recently.
// GET ?machine=&after=seq   waits for the next picture of that machine's Chrome window (at most 8 s).
// POST {machine, input}     a click, key, text or command for the window.
function gate(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
}

export async function GET(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  const url = new URL(request.url);
  const machine = url.searchParams.get('machine');
  if (machine === null) {
    const status = readConnectorStatus()?.status as { machines?: { machine: string; busy: boolean }[] } | undefined;
    const webVersion = webVersionInfo();
    return Response.json({ machines: status?.machines ?? [], webVersion, connectorBundle: { release: webVersion.connectorRelease, hash: webVersion.bundleHash, briefVersion: webVersion.briefVersion } }, { headers: privateHeaders });
  }
  if (!validMachine(machine)) return Response.json({ code: 'invalid_machine' }, { status: 400, headers: privateHeaders });
  const after = Number(url.searchParams.get('after') ?? 0);
  const result = await readFrame(machine, Number.isInteger(after) && after >= 0 ? after : 0, 8_000, request.signal);
  return Response.json(result, { headers: privateHeaders });
}

export async function POST(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return Response.json(null, { status: 403 });
  const body = await request.json().catch(() => null) as { machine?: unknown; input?: unknown } | null;
  if (!validMachine(body?.machine)) return Response.json({ code: 'invalid_machine' }, { status: 400, headers: privateHeaders });
  const input = parseInput(body!.input);
  if (!input) return Response.json({ code: 'invalid_input' }, { status: 400, headers: privateHeaders });
  return queueInput(body!.machine, input) ? Response.json({ ok: true }, { headers: privateHeaders })
    : Response.json({ code: 'too_many_inputs' }, { status: 429, headers: privateHeaders });
}
