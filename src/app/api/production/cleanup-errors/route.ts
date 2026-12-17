import { z } from 'zod';
import { accountRequest, reply } from '@/lib/account-request';
import {
  ErrorCleanupError,
  cleanupErrorDrafts,
  previewErrorCleanup,
  type ErrorCleanupScope,
} from '@/lib/error-cleanup';

const scopeSchema = z.strictObject({
  profileId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(),
  accountRef: z.string().min(1).max(200).optional(),
});
const bodySchema = z.strictObject({
  confirm: z.literal(true),
  draftIds: z.array(z.uuid()).min(1).max(500),
  scope: scopeSchema.optional(),
});

function admin(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return { rejection };
  if (account.role !== 'super_admin') return { rejection: reply({ code: 'forbidden' }, 403) };
  return { account };
}

function failure(error: unknown) {
  if (error instanceof ErrorCleanupError) {
    const status = error.code === 'workspace_missing' ? 404
      : error.code === 'stale_preview' ? 409 : 400;
    return reply({ code: error.code }, status);
  }
  return reply({ code: 'unavailable' }, 503);
}

// Preview is read-only and scoped per business profile + TikTok account.
// It lists only terminal render/posting errors; active and healthy work is
// either marked blocked or omitted by lib/error-cleanup.
export async function GET(request: Request) {
  const { rejection } = admin(request);
  if (rejection) return rejection;
  const url = new URL(request.url);
  const parsed = scopeSchema.safeParse({
    ...(url.searchParams.has('profileId') ? { profileId: url.searchParams.get('profileId') } : {}),
    ...(url.searchParams.has('accountRef') ? { accountRef: url.searchParams.get('accountRef') } : {}),
  });
  if (!parsed.success) return reply({ code: 'invalid_scope' }, 400);
  try {
    return reply(previewErrorCleanup(parsed.data as ErrorCleanupScope));
  } catch (error) {
    return failure(error);
  }
}

// Deletion requires the explicit confirmation flag plus the exact draft ids
// from a preview. The server reclassifies them inside the delete transaction,
// so a stale or forged list cannot remove healthy/active content.
export async function POST(request: Request) {
  const { rejection } = admin(request);
  if (rejection) return rejection;
  const parsed = bodySchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'confirmation_required' }, 400);
  try {
    return reply(cleanupErrorDrafts({
      confirm: true,
      draftIds: parsed.data.draftIds,
      scope: parsed.data.scope as ErrorCleanupScope | undefined,
    }));
  } catch (error) {
    return failure(error);
  }
}
