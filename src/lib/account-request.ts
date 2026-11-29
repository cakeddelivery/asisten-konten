import type { Account } from './accounts';
import { accessMode, currentAccount, privateHeaders } from './private-access';
import { GeminiError, geminiMessages } from './gemini';

export const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });

// Every signed-in account may call these routes. Writes must come from the dashboard's own origin.
export function accountRequest(request: Request, { write = request.method !== 'GET' } = {}): { account: Account; rejection?: undefined } | { account?: undefined; rejection: Response } {
  if (accessMode() !== 'private') return { rejection: reply({ code: 'unavailable' }, 503) };
  if (write && request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return { rejection: reply({ code: 'origin' }, 403) };
  const account = currentAccount(request.headers);
  if (!account) return { rejection: reply({ code: 'signed_out' }, 401) };
  return { account };
}

// A Gemini failure as a reply the dashboard can show as it is.
export function geminiFailure(error: unknown) {
  const code = error instanceof GeminiError ? error.code : 'unavailable';
  const status = ({ not_connected: 409, quota: 429, image_paid: 402, key_format: 400, invalid_key: 400, api_disabled: 400, key_restricted: 400, location: 400, model_missing: 422, blocked: 422 } as Record<string, number>)[code] ?? 502;
  // Google's own words (never the key) help when the reason is unusual.
  const detail = error instanceof GeminiError && error.detail && !['image_paid', 'location'].includes(error.code) ? error.detail.replace(/AIza[\w-]{20,}/g, '…').slice(0, 300) : undefined;
  return reply({ code, message: geminiMessages[code], ...(detail ? { detail } : {}) }, status);
}
