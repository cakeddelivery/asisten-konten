import { NextResponse } from 'next/server';
import { effectivePlan, getAccount, listAccounts, planFor, setAccountPlan, setAccountPlanIn, setAccountStatus, withDb, type PlanId } from '@/lib/accounts';
import { addEntryIn, jakartaDay } from '@/lib/ledger';
import { recordAffiliateCommissionIn } from '@/lib/affiliate';
import { accessMode, authorizedHeaders, privateHeaders } from '@/lib/private-access';

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: privateHeaders });
function gate(request: Request, write = false) {
  if (accessMode() !== 'private') return reply({ error: 'unavailable' }, 503);
  if (!authorizedHeaders(request.headers)) return reply({ error: 'forbidden' }, 403);
  if (write && request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return reply({ error: 'origin' }, 403);
}
const planIds: PlanId[] = ['FREE', 'BASIC', 'PRO', 'BUSINESS'];
function addMonths(from: number, months: number) { const date = new Date(from); date.setMonth(date.getMonth() + months); return date.getTime(); }

// Super admin: every account with the data needed to contact them and the plan that applies now.
export async function GET(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  try {
    const now = Date.now();
    return reply(listAccounts().map(account => ({ id: account.id, email: account.email, username: account.username, fullName: account.fullName,
      whatsapp: account.whatsapp, role: account.role, plan: account.plan, effectivePlan: effectivePlan(account, now), planSource: account.planSource,
      planUntil: account.planUntil, status: account.status, createdAt: account.createdAt, lastLoginAt: account.lastLoginAt,
      complete: !!(account.fullName && account.whatsapp && account.username && account.hasPassword) })));
  } catch { return reply({ error: 'unavailable' }, 503); }
}

// Actions: activate / suspend an account, give a plan for free, record a paid plan (also booked in Laporan),
// or move the account back to Free.
export async function PATCH(request: Request) {
  const rejected = gate(request, true); if (rejected) return rejected;
  const body = await request.json().catch(() => ({})) as { id?: unknown; action?: unknown; plan?: unknown; months?: unknown; amount?: unknown };
  const id = typeof body.id === 'string' ? body.id : '';
  const account = /^[0-9a-f-]{36}$/.test(id) ? getAccount(id) : undefined;
  if (!account) return reply({ error: 'not_found' }, 404);
  if (account.role === 'super_admin') return reply({ error: 'super_admin' }, 409);
  const plan = planIds.includes(body.plan as PlanId) ? body.plan as PlanId : undefined;
  const months = typeof body.months === 'number' && Number.isInteger(body.months) && body.months >= 0 && body.months <= 36 ? body.months : undefined;
  try {
    switch (body.action) {
      case 'suspend': case 'activate':
        setAccountStatus(id, body.action === 'suspend' ? 'suspended' : 'active'); break;
      case 'free':
        setAccountPlan(id, 'FREE', 'free', null); break;
      case 'gift':
        if (!plan || plan === 'FREE' || months === undefined) return reply({ error: 'invalid' }, 422);
        setAccountPlan(id, plan, 'gift', months === 0 ? null : addMonths(Date.now(), months)); break;
      case 'payment': {
        if (!plan || plan === 'FREE' || !months) return reply({ error: 'invalid' }, 422);
        // A paid month starts when the current paid period ends, so paying early does not lose days.
        const start = account.planSource === 'paid' && account.plan === plan && account.planUntil && account.planUntil > Date.now() ? account.planUntil : Date.now();
        const amount = typeof body.amount === 'number' && Number.isSafeInteger(body.amount) && body.amount >= 0 ? body.amount : planFor(plan).price * months;
        // One transaction (audit 2026-12-21): plan, Laporan income, and
        // the affiliate commission commit together or not at all.
        withDb(db => {
          db.exec('BEGIN IMMEDIATE');
          try {
            setAccountPlanIn(db, id, plan, 'paid', addMonths(start, months));
            if (amount > 0) {
              addEntryIn(db, { day: jakartaDay(), kind: 'income', category: 'Langganan ' + planFor(plan).name, amount,
                note: `@${account.username ?? account.email} · ${months} bulan`, userId: id });
              // First paid plan of a referred account earns its affiliate one commission (held 7 days).
              recordAffiliateCommissionIn(db, { userId: id, plan, amount });
            }
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
        });
        break;
      }
      default: return reply({ error: 'invalid' }, 422);
    }
    return reply({ ok: true });
  } catch { return reply({ error: 'unavailable' }, 503); }
}
