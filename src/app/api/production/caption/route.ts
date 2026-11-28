import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { aiCaption, aiVideoDirection } from '@/lib/ai-copywriter';
import { contentCaption } from '@/lib/content-caption';
import { z } from 'zod';

const input = z.object({
  title: z.string().trim().min(1).max(100), goal: z.string().trim().min(1).max(200), audience: z.string().trim().min(1).max(200),
  tone: z.string().trim().max(100), persona: z.string().min(1).max(40), cta: z.string().trim().min(1).max(80),
  restrictions: z.string().max(300).optional(),
  product: z.object({ name: z.string().min(1).max(100), knowledge: z.string().min(1).max(1500), category: z.string().max(80).optional() }).optional(),
});
function gate(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
}
export async function POST(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return Response.json(null, {status: 403});
  const parsed = input.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return Response.json({code: 'invalid_brief'}, {status: 400, headers: privateHeaders});
  const brief = parsed.data;
  const [ai, direction] = await Promise.all([aiCaption(brief, brief.product), aiVideoDirection(brief, brief.product)]);
  const fallback = contentCaption({ ...brief, duration: '10', restrictions: brief.restrictions ?? '', cadence: '-' } as Parameters<typeof contentCaption>[0],
    brief.product ? { id: '00000000-0000-4000-8000-000000000000', persona: 'SELLER', name: brief.product.name, knowledge: brief.product.knowledge,
      category: brief.product.category ?? '', target: '', shopId: '', weight: 0 } : undefined);
  return Response.json({ caption: ai ?? fallback, direction, source: ai ? 'ai' : 'template' },
    {headers: privateHeaders});
}