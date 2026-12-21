import { accountRequest, reply } from '@/lib/account-request';
import { affiliateStatus, ensureAffiliateCode, listRequestedAffiliatePayouts, markAffiliatePayoutPaid, requestAffiliatePayout } from '@/lib/affiliate';

// The signed-in account's affiliate program: GET status, POST {action:'code'} creates the code (idempotent),
// POST {action:'payout'} requests payout of the available balance. Super admin: PATCH {payoutId} marks paid.
export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  // Super admin also sees every requested payout, so the panel can
  // offer "Tandai lunas" (PATCH below) — before this the API existed
  // with no UI and payouts could never be closed (audit 2026-12-21).
  return reply({ ...affiliateStatus(account.id),
    ...(account.role === 'super_admin' ? { adminPayouts: listRequestedAffiliatePayouts() } : {}) });
}
export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => ({})) as { action?: unknown };
  if (body.action === 'code') { ensureAffiliateCode(account.id); return reply(affiliateStatus(account.id)); }
  if (body.action === 'payout') {
    const result = requestAffiliatePayout(account.id);
    if ('error' in result) return reply({ code: result.error, message: 'Saldo tersedia belum mencapai minimal pencairan Rp100.000.' }, 422);
    return reply(affiliateStatus(account.id));
  }
  return reply({ code: 'invalid' }, 422);
}
export async function PATCH(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  if (account.role !== 'super_admin') return reply({ code: 'forbidden' }, 403);
  const body = await request.json().catch(() => ({})) as { payoutId?: unknown };
  const paid = typeof body.payoutId === 'string' ? markAffiliatePayoutPaid(body.payoutId) : undefined;
  return paid ? reply({ ok: true, ...paid }) : reply({ code: 'not_found' }, 404);
}
