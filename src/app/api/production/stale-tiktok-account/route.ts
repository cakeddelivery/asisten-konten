import { z } from 'zod';
import { accountRequest, reply } from '@/lib/account-request';
import {
  StaleTikTokError,
  previewStaleTikTokAccounts,
  removeStaleTikTokAccount,
} from '@/lib/stale-tiktok-account';
import { listTikTokAccounts } from '@/lib/tiktok';

const bodySchema = z.strictObject({
  confirm: z.literal(true),
  accountRef: z.string().regex(/^browser:[A-Za-z0-9_.]{2,24}$/),
});

function admin(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return { rejection };
  if (account.role !== 'super_admin') return { rejection: reply({ code: 'forbidden' }, 403) };
  return { account };
}

function failure(error: unknown) {
  if (error instanceof StaleTikTokError) {
    const status = error.code === 'not_found' || error.code === 'workspace_missing' ? 404
      : error.code === 'blocked' || error.code === 'stale_preview' ? 409 : 400;
    return reply({ code: error.code }, status);
  }
  return reply({ code: 'unavailable' }, 503);
}

// Usernames connected through TikTok OAuth, so a stale browser row for the
// same account is blocked instead of silently orphaning the OAuth link.
async function oauthUsernames() {
  try {
    return (await listTikTokAccounts())
      .filter(item => !('browser' in item && item.browser) && item.username)
      .map(item => item.username!);
  } catch { return []; }
}

// Preview: every stale browser TikTok account with its impact (production
// profile/Autopilot, linked business profiles, slots, error drafts) and
// per-account blockers. Read-only.
export async function GET(request: Request) {
  const { rejection } = admin(request);
  if (rejection) return rejection;
  try {
    return reply({ accounts: previewStaleTikTokAccounts({ oauthUsernames: await oauthUsernames() }) });
  } catch (error) {
    return failure(error);
  }
}

// Removal needs explicit confirmation for one account; the server
// revalidates stale/healthy/active/OAuth state inside the transaction.
export async function POST(request: Request) {
  const { rejection } = admin(request);
  if (rejection) return rejection;
  const parsed = bodySchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'confirmation_required' }, 400);
  try {
    return reply(removeStaleTikTokAccount({
      confirm: true,
      accountRef: parsed.data.accountRef,
      oauthUsernames: await oauthUsernames(),
    }));
  } catch (error) {
    return failure(error);
  }
}
