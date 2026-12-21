import { randomUUID } from 'node:crypto';
import { withDb } from './accounts';
import type { DatabaseSync } from 'node:sqlite';

// Asiko's own bookkeeping for Laporan: money in (subscriptions and other income) and money out (servers, Flow
// credits, ads, ...). Amounts are whole rupiah.
export type LedgerKind = 'income' | 'expense';
export type LedgerEntry = { id: string; day: string; kind: LedgerKind; category: string; amount: number; note: string; userId: string | null; createdAt: number };
export const incomeCategories = ['Langganan Basic', 'Langganan Pro', 'Langganan Business', 'Jasa pembuatan konten', 'Pendapatan lain'];
export const expenseCategories = ['Server & VPS', 'Domain', 'Kredit Google Flow / AI', 'Iklan & promosi', 'Komisi affiliate', 'Gaji & honor', 'Perangkat & internet', 'Pengeluaran lain'];

export function validEntry(input: { day?: unknown; kind?: unknown; category?: unknown; amount?: unknown; note?: unknown }) {
  const day = typeof input.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.day) && !Number.isNaN(Date.parse(input.day + 'T00:00:00Z')) ? input.day : undefined;
  const kind: LedgerKind | undefined = input.kind === 'income' || input.kind === 'expense' ? input.kind : undefined;
  const category = typeof input.category === 'string' ? input.category.trim().slice(0, 60) : '';
  const amount = typeof input.amount === 'number' && Number.isSafeInteger(input.amount) && input.amount > 0 && input.amount <= 10_000_000_000 ? input.amount : undefined;
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 300) : '';
  if (!day || !kind || !category || !amount) return undefined;
  return { day, kind, category, amount, note };
}

export type LedgerEntryInput = { day: string; kind: LedgerKind; category: string; amount: number; note: string; userId?: string | null };
/** Insert inside a caller's transaction (catat-bayar / payout lunas must
 * book plan+payout and Laporan atomically, audit 2026-12-21). */
export function addEntryIn(db: DatabaseSync, entry: LedgerEntryInput) {
  const id = randomUUID();
  db.prepare('INSERT INTO ledger(id,day,kind,category,amount,note,user_id,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, entry.day, entry.kind, entry.category, entry.amount, entry.note, entry.userId ?? null, Date.now());
  return id;
}
export function addEntry(entry: LedgerEntryInput) {
  return withDb(db => addEntryIn(db, entry));
}
export function deleteEntry(id: string) {
  return withDb(db => db.prepare('DELETE FROM ledger WHERE id=?').run(id).changes === 1);
}
export function listEntries(year: number) {
  return withDb(db => (db.prepare("SELECT * FROM ledger WHERE substr(day,1,4)=? ORDER BY day DESC, created_at DESC").all(String(year)) as Record<string, unknown>[])
    .map(row => ({ id: String(row.id), day: String(row.day), kind: row.kind === 'income' ? 'income' : 'expense', category: String(row.category),
      amount: Number(row.amount), note: String(row.note ?? ''), userId: (row.user_id as string) ?? null, createdAt: Number(row.created_at) }) as LedgerEntry));
}
export const jakartaDay = (now = Date.now()) => new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
