import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb, type PlanId } from './accounts';
import { eligibleCommission } from './domain';
import { addEntryIn, jakartaDay } from './ledger';

// Real affiliate program (was a hard-coded "kode latihan" panel with no backend): one code per account, a referral
// bound only when a NEW account registers through the link, one commission on that referral's first paid plan,
// held 7 days, payout from Rp100.000. The rate is server configuration (ASIKO_AFFILIATE_RATE_BPS, basis points);
// the default below must be confirmed by the owner before this is merged/deployed.
export const AFFILIATE_HOLD_MS = 7 * 24 * 3600_000;
export const AFFILIATE_MIN_PAYOUT = 100_000;
export const affiliateRateBps = () => {
  const raw = Number(process.env.ASIKO_AFFILIATE_RATE_BPS);
  return Number.isInteger(raw) && raw >= 0 && raw <= 10_000 ? raw : 2000;
};
export const affiliateCodePattern = /^ASKO[A-F0-9]{8}$/;
export const REF_COOKIE = 'asiko_ref';

export function ensureAffiliateTables(db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS affiliate_code(user_id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS affiliate_referral(referred_user_id TEXT PRIMARY KEY, affiliate_user_id TEXT NOT NULL,
        code TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS affiliate_commission(id TEXT PRIMARY KEY, referred_user_id TEXT NOT NULL UNIQUE,
        affiliate_user_id TEXT NOT NULL, plan TEXT NOT NULL, payment_amount INTEGER NOT NULL, rate_bps INTEGER NOT NULL,
        amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', available_at INTEGER NOT NULL,
        payout_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS affiliate_payout(id TEXT PRIMARY KEY, affiliate_user_id TEXT NOT NULL,
        amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'requested', requested_at INTEGER NOT NULL, paid_at INTEGER)`);
}
function table<T>(work: (db: DatabaseSync) => T) {
  return withDb(db => { ensureAffiliateTables(db); return work(db); });
}

export function ensureAffiliateCode(userId: string, now = Date.now()) {
  return table(db => {
    const existing = db.prepare('SELECT code FROM affiliate_code WHERE user_id=?').get(userId) as { code: string } | undefined;
    if (existing) return existing.code;
    for (let attempt = 0; attempt < 20; attempt++) {
      const code = 'ASKO' + randomBytes(4).toString('hex').toUpperCase();
      try { db.prepare('INSERT INTO affiliate_code(user_id,code,created_at) VALUES(?,?,?)').run(userId, code, now); return code; }
      catch { /* code collision: try another */ }
    }
    throw Error('affiliate_code');
  });
}

// Binds a referral for a just-created account. Self-referral and unknown codes bind nothing; an existing account
// can never be (re)bound, so old users cannot be claimed after the fact.
export function bindReferral(referredUserId: string, rawCode: string | undefined, now = Date.now()) {
  const code = (rawCode ?? '').trim().toUpperCase();
  if (!affiliateCodePattern.test(code)) return false;
  return table(db => {
    const owner = db.prepare('SELECT user_id FROM affiliate_code WHERE code=?').get(code) as { user_id: string } | undefined;
    if (!owner || owner.user_id === referredUserId) return false;
    return db.prepare('INSERT OR IGNORE INTO affiliate_referral(referred_user_id,affiliate_user_id,code,created_at) VALUES(?,?,?,?)')
      .run(referredUserId, owner.user_id, code, now).changes === 1;
  });
}

// Called when an admin records a paid plan. Only the referral's first payment earns, exactly once (UNIQUE row),
// at the rate in force at that moment (snapshot). Gift/free plans never reach here as payments.
export function recordAffiliateCommissionIn(db: DatabaseSync,
  input: { userId: string; plan: PlanId; amount: number }, now = Date.now()) {
  if (input.amount <= 0) return undefined;
  ensureAffiliateTables(db);
  {
    // JOIN app_user both sides: an orphan referral row (referred or
    // affiliate account gone) never earns (audit 2026-12-21).
    const referral = db.prepare(`SELECT r.affiliate_user_id FROM affiliate_referral r
      JOIN app_user referred ON referred.id=r.referred_user_id
      JOIN app_user affiliate ON affiliate.id=r.affiliate_user_id
      WHERE r.referred_user_id=?`).get(input.userId) as { affiliate_user_id: string } | undefined;
    if (!referral) return undefined;
    const already = db.prepare('SELECT id FROM affiliate_commission WHERE referred_user_id=?').get(input.userId);
    if (!eligibleCommission({ isFirstPayment: !already, plan: input.plan, affiliateUserId: referral.affiliate_user_id, userId: input.userId })) return undefined;
    const rateBps = affiliateRateBps();
    const amount = Math.floor(input.amount * rateBps / 10_000);
    const id = randomUUID();
    db.prepare(`INSERT INTO affiliate_commission(id,referred_user_id,affiliate_user_id,plan,payment_amount,rate_bps,amount,status,available_at,created_at)
      VALUES(?,?,?,?,?,?,?,'pending',?,?)`).run(id, input.userId, referral.affiliate_user_id, input.plan, input.amount, rateBps, amount, now + AFFILIATE_HOLD_MS, now);
    return { id, affiliateUserId: referral.affiliate_user_id, amount, rateBps, availableAt: now + AFFILIATE_HOLD_MS };
  }
}
export function recordAffiliateCommission(input: { userId: string; plan: PlanId; amount: number }, now = Date.now()) {
  return table(db => recordAffiliateCommissionIn(db, input, now));
}

export function affiliateStatus(userId: string, now = Date.now()) {
  return table(db => {
    const code = (db.prepare('SELECT code FROM affiliate_code WHERE user_id=?').get(userId) as { code: string } | undefined)?.code ?? null;
    // Referral count joins app_user: orphan rows (account deleted) do
    // not inflate "Referral terdaftar" (audit 2026-12-21: Affiliate 7
    // vs Laporan 0 was partly orphan/semantic mismatch).
    const referrals = Number((db.prepare(`SELECT COUNT(*) AS n FROM affiliate_referral r
      JOIN app_user referred ON referred.id=r.referred_user_id
      JOIN app_user affiliate ON affiliate.id=r.affiliate_user_id
      WHERE r.affiliate_user_id=?`).get(userId) as { n: number }).n);
    const rows = db.prepare(`SELECT c.amount,c.status,c.available_at,c.payout_id,c.created_at,
        p.status AS payout_status FROM affiliate_commission c
        LEFT JOIN affiliate_payout p ON p.id=c.payout_id
        WHERE c.affiliate_user_id=? ORDER BY c.created_at DESC`).all(userId) as
      { amount: number; status: string; available_at: number; payout_id: string | null; created_at: number; payout_status: string | null }[];
    let pending = 0, available = 0, paid = 0, requested = 0;
    for (const row of rows) {
      if (row.payout_status === 'paid') paid += Number(row.amount);
      else if (row.payout_id) requested += Number(row.amount);
      else if (Number(row.available_at) <= now) available += Number(row.amount);
      else pending += Number(row.amount);
    }
    const payouts = (db.prepare('SELECT id,amount,status,requested_at,paid_at FROM affiliate_payout WHERE affiliate_user_id=? ORDER BY requested_at DESC LIMIT 20').all(userId) as Record<string, unknown>[])
      .map(row => ({ id: String(row.id), amount: Number(row.amount), status: String(row.status), requestedAt: Number(row.requested_at), paidAt: row.paid_at == null ? null : Number(row.paid_at) }));
    return { code, rateBps: affiliateRateBps(), holdDays: AFFILIATE_HOLD_MS / 86_400_000,
      minPayout: AFFILIATE_MIN_PAYOUT, referrals, pending, available, paid, requested,
      commissions: rows.map(row => ({ amount: Number(row.amount), availableAt: Number(row.available_at), createdAt: Number(row.created_at),
        state: row.payout_status === 'paid' ? 'paid' : row.payout_id ? 'payout_requested'
          : Number(row.available_at) <= now ? 'available' : 'pending' })), payouts };
  });
}

// Requests payout of everything available; commissions are locked to the payout so they cannot be requested twice.
// An admin marks it paid (transfer is manual), which books the expense in Laporan.
export function requestAffiliatePayout(userId: string, now = Date.now()) {
  return table(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const rows = db.prepare('SELECT id,amount FROM affiliate_commission WHERE affiliate_user_id=? AND payout_id IS NULL AND available_at<=?').all(userId, now) as { id: string; amount: number }[];
      const amount = rows.reduce((sum, row) => sum + Number(row.amount), 0);
      if (amount < AFFILIATE_MIN_PAYOUT) { db.exec('ROLLBACK'); return { error: 'below_minimum' as const, amount }; }
      const id = randomUUID();
      db.prepare('INSERT INTO affiliate_payout(id,affiliate_user_id,amount,status,requested_at) VALUES(?,?,?,\'requested\',?)').run(id, userId, amount, now);
      for (const row of rows) db.prepare("UPDATE affiliate_commission SET payout_id=?, status='payout_requested' WHERE id=?").run(id, row.id);
      db.exec('COMMIT');
      return { id, amount };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  });
}

export function markAffiliatePayoutPaid(payoutId: string, now = Date.now()) {
  // One transaction (audit 2026-12-21): payout + commissions + the
  // Laporan expense commit together or not at all — a crash between
  // them used to leave a paid payout with no expense (or the reverse
  // on retry, a double expense).
  return table(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT affiliate_user_id,amount,status FROM affiliate_payout WHERE id=?').get(payoutId) as
        { affiliate_user_id: string; amount: number; status: string } | undefined;
      if (!row || row.status === 'paid') { db.exec('ROLLBACK'); return undefined; }
      db.prepare("UPDATE affiliate_payout SET status='paid', paid_at=? WHERE id=? AND status<>'paid'").run(now, payoutId);
      db.prepare("UPDATE affiliate_commission SET status='paid' WHERE payout_id=?").run(payoutId);
      addEntryIn(db, { day: jakartaDay(now), kind: 'expense', category: 'Komisi affiliate',
        amount: Number(row.amount), note: 'Pencairan komisi affiliate', userId: row.affiliate_user_id });
      db.exec('COMMIT');
      return { userId: row.affiliate_user_id, amount: Number(row.amount) };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  });
}

/** Requested payouts awaiting a super-admin transfer, for the lunas UI. */
export function listRequestedAffiliatePayouts() {
  return table(db => (db.prepare(`SELECT p.id,p.amount,p.requested_at,p.affiliate_user_id,
      u.email,u.username,u.full_name FROM affiliate_payout p
      LEFT JOIN app_user u ON u.id=p.affiliate_user_id
      WHERE p.status='requested' ORDER BY p.requested_at ASC LIMIT 100`).all() as Record<string, unknown>[])
    .map(row => ({ id: String(row.id), amount: Number(row.amount),
      requestedAt: Number(row.requested_at), affiliateUserId: String(row.affiliate_user_id),
      affiliate: String(row.full_name || row.username || row.email || row.affiliate_user_id) })));
}
