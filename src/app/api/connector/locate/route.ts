import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { ADMIN_SPACE, browserMode, geminiConnected, geminiText } from '@/lib/gemini';
import { MAX_LOCATE_IMAGE, locatePrompt, parseLocateAnswer, parseLocateRequest } from '@/lib/ui-locate';

// Where is this element on the screenshot? Asked by the connector when TikTok Studio changed and a step's element is
// not found any more (lib/ui-locate). Gemini of the Asiko admin answers; nothing here clicks anything.
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_LOCATE_IMAGE * 1.4 + 4096) return reply({ found: false, reason: 'too_large' }, 413);
  const parsed = parseLocateRequest(await request.json().catch(() => null));
  if (!parsed) return reply({ found: false, reason: 'invalid_request' }, 422);
  // Browser mode: only the dashboard in a browser can reach Gemini, the server cannot.
  if (!geminiConnected(ADMIN_SPACE)) return reply({ found: false, reason: 'gemini_not_connected' });
  if (browserMode(ADMIN_SPACE)) return reply({ found: false, reason: 'gemini_browser_mode' });
  try {
    const answer = await geminiText(ADMIN_SPACE, { prompt: locatePrompt(parsed), images: [{ mimeType: 'image/png', data: parsed.image }], json: true, temperature: 0 });
    return reply(parseLocateAnswer(answer.text));
  } catch {
    return reply({ found: false, reason: 'gemini_unavailable' });
  }
}
