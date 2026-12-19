import { accountRequest, geminiFailure, reply } from '@/lib/account-request';
import { agentPhoto, agentPhotoTimes, storeAgentPhoto } from '@/lib/agent-photos';
import { aiTeam, isTeamName, teamPortraitPrompt } from '@/lib/ai-team';
import { completeImage } from '@/lib/characters';
import { ADMIN_SPACE, browserMode, geminiImage } from '@/lib/gemini';

// GET: which team portraits exist (?name= returns that picture), for every signed-in account.
// POST {name}: the super admin makes (or remakes) a portrait with the admin's Gemini key.
export async function GET(request: Request) {
  const { rejection } = accountRequest(request);
  if (rejection) return rejection;
  const name = new URL(request.url).searchParams.get('name');
  if (!name) return reply(agentPhotoTimes());
  const photo = isTeamName(name) ? agentPhoto(name) : undefined;
  if (!photo) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(photo.bytes), { headers: { 'content-type': photo.mime, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
}

export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  if (account.role !== 'super_admin') return reply({ code: 'forbidden' }, 403);
  const body = await request.json().catch(() => undefined) as { name?: unknown; image?: unknown } | undefined;
  const member = aiTeam.find(item => item.name === body?.name);
  if (!member) return reply({ code: 'name' }, 400);
  // A portrait made in the admin's own browser (browser mode) is only stored here.
  if (typeof body?.image === 'string') {
    const bytes = Buffer.from(body.image.replace(/^data:[^,]*,/, ''), 'base64');
    const mime = completeImage(bytes);
    if (!mime || bytes.length > 3_000_000) return reply({ code: 'image', message: 'Gambar tidak bisa dipakai. Coba lagi.' }, 422);
    return reply({ name: member.name, updatedAt: storeAgentPhoto(member.name, mime, bytes) });
  }
  if (browserMode(ADMIN_SPACE)) return reply({ code: 'browser' }, 409);
  try {
    const picture = await geminiImage(ADMIN_SPACE, { prompt: teamPortraitPrompt(member.look), aspectRatio: '1:1' });
    const mime = completeImage(picture.data);
    if (!mime) return reply({ code: 'image', message: 'Gemini mengirim gambar yang tidak bisa dipakai. Coba lagi.' }, 502);
    return reply({ name: member.name, updatedAt: storeAgentPhoto(member.name, mime, picture.data) });
  } catch (error) { return geminiFailure(error); }
}
