import { accountRequest } from '@/lib/account-request';
import { spaceOf } from '@/lib/gemini';
import { mediaImage } from '@/lib/media';

// One stored photo, only for the account that owns it.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const picture = mediaImage(spaceOf(account), (await params).id);
  if (!picture) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(picture.bytes), { headers: { 'content-type': picture.mime, 'cache-control': 'private, max-age=604800, immutable', 'x-content-type-options': 'nosniff' } });
}
