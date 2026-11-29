import { accountRequest, reply } from '@/lib/account-request';
import { geminiKeyFor, spaceOf } from '@/lib/gemini';

// The account's own Gemini key, for its own browser: used when Google refuses the server's location, so the
// dashboard calls Gemini directly from the person's browser. Same-origin only and never cached.
export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return reply({ code: 'origin' }, 403);
  const key = geminiKeyFor(spaceOf(account));
  return key ? reply({ key }) : reply({ code: 'not_connected' }, 409);
}
