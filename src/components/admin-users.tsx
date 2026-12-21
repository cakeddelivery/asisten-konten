'use client';
import { useEffect, useMemo, useState } from 'react';
import { Gift, MessageCircle, Search, ShieldCheck, UserX, Wallet } from 'lucide-react';
import { Modal } from './ui';
import { plans, rupiah } from '@/lib/plans';

type Row = {
  id: string; email: string; username: string | null; fullName: string | null; whatsapp: string | null; role: string;
  plan: string; effectivePlan: string; planSource: string; planUntil: number | null; status: string; createdAt: number; lastLoginAt: number | null; complete: boolean;
};
const date = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' });
const planName = (id: string) => plans.find(plan => plan.id === id)?.name ?? id;
const paidPlans = plans.filter(plan => plan.price > 0);

// Super admin: every account, its contact details and plan, with the actions to give access.
export function AdminUsers() {
  const [rows, setRows] = useState<Row[]>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [action, setAction] = useState<{ row: Row; kind: 'gift' | 'payment' }>();
  const [notice, setNotice] = useState('');
  async function load() {
    try {
      const response = await fetch('/api/admin/users', { cache: 'no-store' });
      if (!response.ok) throw Error();
      setRows(await response.json());
    } catch { setError('Data pengguna belum bisa dimuat. Muat ulang halaman.'); }
  }
  useEffect(() => { void load(); }, []);
  async function act(id: string, body: Record<string, unknown>, done: string) {
    const response = await fetch('/api/admin/users', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, ...body }) });
    if (!response.ok) { setNotice('Perubahan gagal disimpan.'); return false; }
    setNotice(done); await load(); return true;
  }
  const shown = useMemo(() => (rows ?? []).filter(row => {
    const text = `${row.fullName} ${row.username} ${row.email} ${row.whatsapp}`.toLowerCase();
    if (query && !text.includes(query.toLowerCase())) return false;
    if (filter === 'suspended') return row.status === 'suspended';
    if (filter === 'incomplete') return !row.complete;
    if (filter !== 'all') return row.effectivePlan === filter;
    return true;
  }), [rows, query, filter]);
  // Two labelled denominators (audit 2026-12-21: stat said 1, the list
  // showed 2): the list includes super admin rows, the plan stats do not.
  const users = (rows ?? []).filter(row => row.role !== 'super_admin');
  const stats = [
    ['Total akun (termasuk super admin)', (rows ?? []).length],
    ['Pengguna non-admin', users.length],
    ['Berbayar (non-admin)', users.filter(row => row.effectivePlan !== 'FREE' && row.planSource === 'paid').length],
    ['Paket gratis dari admin', users.filter(row => row.effectivePlan !== 'FREE' && row.planSource === 'gift').length],
    ['Nonaktif (non-admin)', users.filter(row => row.status === 'suspended').length],
  ] as const;
  if (error) return <p className="work-notice" role="alert">{error}</p>;
  if (!rows) return <p className="compact-help" role="status">Memuat pengguna…</p>;
  return <>
    {notice && <p className="work-notice" role="status">{notice}</p>}
    <div className="admin-stats">{stats.map(([label, value]) => <div className="stat" key={label}><div><strong>{value}</strong><span>{label}</span></div></div>)}</div>
    <section className="work-card">
      <div className="admin-tools">
        <label className="search"><Search size={16}/><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Cari nama, username, email, WhatsApp" aria-label="Cari pengguna"/></label>
        <div className="seg" role="group" aria-label="Filter">{[['all', 'Semua'], ...plans.map(plan => [plan.id, plan.name]), ['incomplete', 'Belum lengkap'], ['suspended', 'Nonaktif']].map(([value, label]) =>
          <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
      </div>
      {!shown.length ? <p className="compact-help" style={{ padding: '18px 0' }}>Belum ada pengguna yang cocok.</p> : <ul className="user-list">{shown.map(row => <li key={row.id} className="user-row" data-suspended={row.status === 'suspended'}>
        <span className="avatar">{(row.fullName || row.email).charAt(0).toUpperCase()}</span>
        <div className="user-main">
          <strong>{row.fullName || 'Belum mengisi nama'} {row.role === 'super_admin' && <span className="pill pill-accent pill-plain"><ShieldCheck size={12}/> Super admin</span>}</strong>
          <small>{row.username ? '@' + row.username + ' · ' : ''}{row.email}</small>
          <small>{row.whatsapp ? <a className="text-link" href={`https://wa.me/${row.whatsapp}`} target="_blank" rel="noreferrer"><MessageCircle size={13}/> +{row.whatsapp}</a> : 'WhatsApp belum diisi'} · Daftar {date.format(row.createdAt)}{row.lastLoginAt ? ' · Login ' + date.format(row.lastLoginAt) : ''}</small>
        </div>
        <div className="user-plan">
          <span className={'pill ' + (row.effectivePlan === 'FREE' ? 'pill-plain' : row.planSource === 'gift' ? 'pill-accent' : 'pill-ok')}>{planName(row.effectivePlan)}{row.effectivePlan !== 'FREE' && row.planSource === 'gift' ? ' · gratis' : ''}</span>
          <small>{row.planUntil && row.effectivePlan !== 'FREE' ? 's.d. ' + date.format(row.planUntil) : row.effectivePlan !== 'FREE' ? 'tanpa batas' : row.complete ? '' : 'identitas belum lengkap'}</small>
          {row.status === 'suspended' && <span className="pill pill-bad">Nonaktif</span>}
        </div>
        {row.role !== 'super_admin' && <div className="user-actions">
          <button type="button" className="btn btn-outline btn-small" onClick={() => setAction({ row, kind: 'payment' })}><Wallet size={15}/> Catat bayar</button>
          <button type="button" className="btn btn-outline btn-small" onClick={() => setAction({ row, kind: 'gift' })}><Gift size={15}/> Beri gratis</button>
          {row.effectivePlan !== 'FREE' && <button type="button" className="btn btn-ghost btn-small" onClick={() => { if (window.confirm(`Kembalikan ${row.fullName || row.email} ke paket Free?`)) void act(row.id, { action: 'free' }, 'Paket dikembalikan ke Free.'); }}>Ke Free</button>}
          <button type="button" className="btn btn-ghost btn-small" onClick={() => {
            const suspend = row.status !== 'suspended';
            if (!suspend || window.confirm(`Nonaktifkan ${row.fullName || row.email}? Mereka langsung keluar dan tidak bisa masuk.`)) void act(row.id, { action: suspend ? 'suspend' : 'activate' }, suspend ? 'Akun dinonaktifkan.' : 'Akun diaktifkan lagi.');
          }}><UserX size={15}/> {row.status === 'suspended' ? 'Aktifkan' : 'Nonaktifkan'}</button>
        </div>}
      </li>)}</ul>}
    </section>
    {action && <PlanDialog row={action.row} kind={action.kind} onClose={() => setAction(undefined)}
      submit={async value => { if (await act(action.row.id, { action: action.kind, ...value }, action.kind === 'gift' ? 'Paket gratis diberikan.' : 'Pembayaran dicatat dan paket aktif. Pemasukan masuk ke Laporan.')) setAction(undefined); }}/>}
  </>;
}

function PlanDialog({ row, kind, onClose, submit }: { row: Row; kind: 'gift' | 'payment'; onClose: () => void; submit: (value: { plan: string; months: number; amount?: number }) => void }) {
  const [plan, setPlan] = useState(row.plan !== 'FREE' ? row.plan : 'PRO');
  const [months, setMonths] = useState(kind === 'gift' ? 1 : 1);
  const price = (plans.find(item => item.id === plan)?.price ?? 0) * months;
  const [amount, setAmount] = useState<number>();
  return <Modal title={kind === 'gift' ? 'Beri paket gratis' : 'Catat pembayaran'} onClose={onClose}>
    <p className="compact-help">{row.fullName || row.email} · {row.username ? '@' + row.username : row.email}</p>
    <form className="form-grid" onSubmit={event => { event.preventDefault(); submit({ plan, months, amount: kind === 'payment' ? amount ?? price : undefined }); }}>
      <label>Paket<select value={plan} onChange={event => setPlan(event.target.value)}>{paidPlans.map(item => <option key={item.id} value={item.id}>{item.name} · {rupiah(item.price)}/bln</option>)}</select></label>
      <label>Lama<select value={months} onChange={event => setMonths(Number(event.target.value))}>
        {kind === 'gift' && <option value={0}>Tanpa batas</option>}{[1, 2, 3, 6, 12].map(value => <option key={value} value={value}>{value} bulan</option>)}</select></label>
      {kind === 'payment' && <label className="full">Jumlah diterima (Rp)<input type="number" min={0} step={1000} value={amount ?? price} onChange={event => setAmount(Number(event.target.value))}/>
        <span className="compact-help">Harga paket: {rupiah(price)}. Ubah kalau ada diskon. Dicatat sebagai pemasukan di Laporan.</span></label>}
      {kind === 'gift' && <p className="full compact-help">Gratis, tidak dicatat sebagai pemasukan. Setelah masa berlaku habis, akun kembali ke Free.</p>}
      <div className="btn-row full"><button className="btn btn-primary" type="submit">{kind === 'gift' ? 'Berikan paket' : 'Simpan pembayaran'}</button><button className="btn btn-outline" type="button" onClick={onClose}>Batal</button></div>
    </form>
  </Modal>;
}
