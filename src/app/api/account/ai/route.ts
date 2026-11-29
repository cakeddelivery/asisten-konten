import { accountRequest, geminiFailure, reply } from '@/lib/account-request';
import { connectGemini, disconnectGemini, geminiModels, geminiStatus, setGeminiModels, spaceOf } from '@/lib/gemini';

// The account's own Gemini API key. GET reports the status (never the key); ?models=1 also lists the models the
// key may use. PUT connects a key after Google accepts it; PATCH picks models; DELETE disconnects.
export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const space = spaceOf(account);
  const status = geminiStatus(space);
  if (!status.connected || new URL(request.url).searchParams.get('models') !== '1') return reply(status);
  try { return reply({ ...status, models: await geminiModels(space) }); }
  catch (error) { return geminiFailure(error); }
}

export async function PUT(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined) as { key?: unknown } | undefined;
  if (typeof body?.key !== 'string') return reply({ code: 'invalid_key' }, 400);
  try { return reply(await connectGemini(spaceOf(account), body.key)); }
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

export async function DELETE(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  disconnectGemini(spaceOf(account));
  return reply({ connected: false });
}
