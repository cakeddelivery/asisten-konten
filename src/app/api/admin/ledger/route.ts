import { NextResponse } from 'next/server';
import { addEntry, deleteEntry, listEntries, validEntry } from '@/lib/ledger';
import { listAccounts, effectivePlan, planFor } from '@/lib/accounts';
import { accessMode, authorizedHeaders, privateHeaders } from '@/lib/private-access';

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: privateHeaders });
function gate(request: Request, write = false) {
  if (accessMode() !== 'private') return reply({ error: 'unavailable' }, 503);
  if (!authorizedHeaders(request.headers)) return reply({ error: 'forbidden' }, 403);
  if (write && request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return reply({ error: 'origin' }, 403);
}

// Laporan: the year's entries plus how many accounts are on each plan (for the subscription estimate).
export async function GET(request: Request) {
  const rejected = gate(request); if (rejected) return rejected;
  const year = Number(new URL(request.url).searchParams.get('year')) || new Date().getFullYear();
  if (year < 2020 || year > 2100) return reply({ error: 'invalid' }, 422);
  try {
    const now = Date.now();
    const subscribers: Record<string, { paid: number; gift: number; revenue: number }> = {};
    for (const account of listAccounts()) {
      if (account.role === 'super_admin' || account.status !== 'active') continue;
      const plan = effectivePlan(account, now);
      if (plan === 'FREE') continue;
      const row = subscribers[plan] ??= { paid: 0, gift: 0, revenue: 0 };
      if (account.planSource === 'paid') { row.paid++; row.revenue += planFor(plan).price; } else row.gift++;
    }
    return reply({ year, entries: listEntries(year), subscribers });
  } catch { return reply({ error: 'unavailable' }, 503); }
}
export async function POST(request: Request) {
  const rejected = gate(request, true); if (rejected) return rejected;
  const entry = validEntry(await request.json().catch(() => ({})));
  if (!entry) return reply({ error: 'invalid' }, 422);
  try { return reply({ id: addEntry(entry) }); } catch { return reply({ error: 'unavailable' }, 503); }
}
export async function DELETE(request: Request) {
  const rejected = gate(request, true); if (rejected) return rejected;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!/^[0-9a-f-]{36}$/.test(id)) return reply({ error: 'invalid' }, 422);
  try { return reply({ ok: deleteEntry(id) }); } catch { return reply({ error: 'unavailable' }, 503); }
}
