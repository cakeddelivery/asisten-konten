import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { storyboardForDraft } from '@/lib/storyboard';

// The storyboard of one saved draft: exactly the script Flow gets (lib/storyboard).
export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const draftId = new URL(request.url).searchParams.get('draft') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(draftId)) return Response.json({ code: 'invalid_draft' }, { status: 400, headers: privateHeaders });
  try {
    const storyboard = storyboardForDraft(draftId);
    return storyboard ? Response.json(storyboard, { headers: privateHeaders }) : Response.json({ code: 'storyboard_unavailable' }, { status: 404, headers: privateHeaders });
  } catch {
    return Response.json({ code: 'storyboard_unavailable' }, { status: 503, headers: privateHeaders });
  }
}
