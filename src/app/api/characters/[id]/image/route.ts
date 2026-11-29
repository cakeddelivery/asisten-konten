import { accountRequest } from '@/lib/account-request';
import { characterImage } from '@/lib/characters';
import { spaceOf } from '@/lib/gemini';

// A character's photo, only for the account (space) that owns it.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const picture = characterImage(spaceOf(account), (await params).id);
  if (!picture) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(picture.bytes), { headers: { 'content-type': picture.mime, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
}
