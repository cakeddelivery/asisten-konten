import { z } from 'zod';
import { accountRequest, geminiFailure, reply } from '@/lib/account-request';
import { browserMode, geminiText, spaceOf } from '@/lib/gemini';
import { ideasPrompt, ideasSystem, parseIdeas } from '@/lib/ai-ideas';

const input = z.object({
  topic: z.string().trim().max(160).optional(),
  persona: z.string().max(40),
  business: z.string().trim().max(80).optional(),
  category: z.string().trim().max(80).optional(),
  products: z.array(z.object({ name: z.string().max(100), knowledge: z.string().max(400) })).max(6).optional(),
});

// Raka: video ideas from what is actually being talked about in Indonesia, found with Google Search through the
// account's own Gemini key. The pages Gemini used come back with the ideas, so nothing is a made-up trend.
export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const parsed = input.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid_request' }, 400);
  if (browserMode(spaceOf(account))) return reply({ code: 'browser' }, 409);
  try {
    const answer = await geminiText(spaceOf(account), { search: true, temperature: 0.9, system: ideasSystem, prompt: ideasPrompt(parsed.data) });
    const ideas = parseIdeas(answer.text);
    if (!ideas.length) return reply({ code: 'empty', message: 'Raka belum menemukan ide. Coba lagi atau tulis topik yang lebih jelas.' }, 502);
    return reply({ ideas, sources: answer.sources, model: answer.model });
  } catch (error) { return geminiFailure(error); }
}
