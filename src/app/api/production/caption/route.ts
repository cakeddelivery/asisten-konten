import { z } from 'zod';
import { accountRequest, reply } from '@/lib/account-request';
import { aiCaption, aiCopywriterConfigured, aiVideoDirection, type Writer } from '@/lib/ai-copywriter';
import { contentCaption } from '@/lib/content-caption';
import { activeTrends } from '@/lib/trend-store';
import { GeminiError, browserMode, geminiConnected, geminiMessages, geminiText, spaceOf } from '@/lib/gemini';

const input = z.object({
  title: z.string().trim().min(1).max(100), goal: z.string().trim().min(1).max(200), audience: z.string().trim().min(1).max(200),
  tone: z.string().trim().max(100), persona: z.string().min(1).max(40), cta: z.string().trim().min(1).max(80),
  restrictions: z.string().max(300).optional(),
  product: z.object({ name: z.string().min(1).max(100), knowledge: z.string().min(1).max(1500), category: z.string().max(80).optional(),
    // Review kuliner: the outlet details and the creator's dialect.
    food: z.object({ price: z.number().int().min(1).max(999_999_999), outlet: z.string().trim().min(1).max(60), location: z.string().trim().min(1).max(60),
      highlight: z.string().trim().max(80).optional(), order: z.string().trim().max(100).optional() }).optional(),
    dialect: z.string().max(20).optional() }).optional(),
});

// Sari (caption + hashtags) and Bima (spoken lines for the video) write for every signed-in account:
// - with the account's own Gemini key when it is connected;
// - otherwise, on the production side, with the server's own copywriter when one is configured;
// - otherwise with the local templates, so a brief is never stuck waiting for copy.
export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const parsed = input.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid_brief' }, 400);
  const brief = parsed.data;
  const space = spaceOf(account);
  let problem: GeminiError | undefined;
  let write: Writer | undefined;
  let source: 'gemini' | 'ai' = 'ai';
  // Browser mode: Google refuses this server's region, so the dashboard writes with Gemini itself.
  const inBrowser = geminiConnected(space) && browserMode(space);
  if (inBrowser) write = async () => undefined;
  else if (geminiConnected(space)) {
    source = 'gemini';
    write = async messages => {
      try {
        return (await geminiText(space, { json: true, system: messages.filter(m => m.role === 'system').map(m => m.content).join('\n'),
          prompt: messages.filter(m => m.role === 'user').map(m => m.content).join('\n\n') })).text;
      } catch (error) { problem = error instanceof GeminiError ? error : new GeminiError('unavailable'); return undefined; }
    };
  } else if (account.role === 'super_admin' && aiCopywriterConfigured()) write = undefined; // the default writer
  else write = async () => undefined;
  // This month's viral words (optional, at most one per text) for writers that run here; the browser asks for them itself.
  const trends = activeTrends();
  const [ai, direction] = await Promise.all([aiCaption(brief, brief.product, write, { trends }), aiVideoDirection(brief, brief.product, write, { trends })]);
  const fallback = contentCaption({ ...brief, duration: '10', restrictions: brief.restrictions ?? '', cadence: '-' } as Parameters<typeof contentCaption>[0],
    brief.product ? { id: '00000000-0000-4000-8000-000000000000', persona: brief.persona, name: brief.product.name, knowledge: brief.product.knowledge,
      category: brief.product.category ?? '', target: '', shopId: '', weight: 0 } : undefined);
  return reply({ caption: ai ?? fallback, direction, source: ai ? source : 'template',
    ...(inBrowser ? { code: 'browser' } : problem ? { code: problem.code, message: geminiMessages[problem.code] } : {}) });
}
