import { accountRequest, geminiFailure, reply } from '@/lib/account-request';
import { connectGemini, disconnectGemini, geminiModels, geminiStatus, setGeminiModels, spaceOf, tryServerMode } from '@/lib/gemini';

// The account's own Gemini API key. GET reports the status (never the key); ?models=1 also lists the models the
// key may use. PUT connects a key after Google accepts it; PATCH picks models; DELETE disconnects.
export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const space = spaceOf(account);
  const status = geminiStatus(space);
  if (!status.connected || status.mode === 'browser' || new URL(request.url).searchParams.get('models') !== '1') return reply(status);
  try { return reply({ ...status, models: await geminiModels(space) }); }
  catch (error) { return geminiFailure(error); }
}

export async function PUT(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined) as { key?: unknown; browser?: { textModel?: unknown; imageModel?: unknown } } | undefined;
  if (typeof body?.key !== 'string') return reply({ code: 'invalid_key' }, 400);
  // `browser`: Google refused the server's location, and the person's browser already checked the key with Google.
  const browser = body.browser && typeof body.browser.textModel === 'string'
    ? { textModel: body.browser.textModel, imageModel: typeof body.browser.imageModel === 'string' ? body.browser.imageModel : '' } : undefined;
  try { return reply(await connectGemini(spaceOf(account), body.key, { browser })); }
  catch (error) { return geminiFailure(error); }
}

export async function PATCH(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined) as { textModel?: unknown; imageModel?: unknown } | undefined;
  const value = (input: unknown) => typeof input === 'string' ? input : undefined;
  if (!setGeminiModels(spaceOf(account), { textModel: value(body?.textModel), imageModel: value(body?.imageModel) })) return reply({ code: 'invalid_model' }, 422);
  return reply(geminiStatus(spaceOf(account)));
}

// POST {action:'server_check'}: tries Gemini from the server again and switches back from browser mode when it works.
export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined) as { action?: unknown } | undefined;
  if (body?.action !== 'server_check') return reply({ code: 'invalid_action' }, 400);
  const space = spaceOf(account);
  const result = await tryServerMode(space);
  return reply({ ...geminiStatus(space), serverCheck: result });
}

export async function DELETE(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  disconnectGemini(spaceOf(account));
  return reply({ connected: false });
}
