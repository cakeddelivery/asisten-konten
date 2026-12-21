'use client';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import { plans, rupiah } from '@/lib/plans';

type Entry = { id: string; day: string; kind: 'income' | 'expense'; category: string; amount: number; note: string; userId: string | null };
type Data = { year: number; entries: Entry[]; subscribers: Record<string, { paid: number; gift: number; revenue: number }> };
const incomeCategories = ['Langganan Basic', 'Langganan Pro', 'Langganan Business', 'Jasa pembuatan konten', 'Pendapatan lain'];
const expenseCategories = ['Server & VPS', 'Domain', 'Kredit Google Flow / AI', 'Iklan & promosi', 'Komisi affiliate', 'Gaji & honor', 'Perangkat & internet', 'Pengeluaran lain'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const short = (value: number) => value >= 1_000_000 ? (value / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 }) + ' jt' : value >= 1000 ? Math.round(value / 1000).toLocaleString('id-ID') + ' rb' : String(value);
const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
// Default period (audit 2026-12-21: Laporan 0 vs Affiliate 7): a whole
// Jakarta year, not the browser's local current month, so recorded
// transactions are not hidden behind an empty month while Affiliate
// counts referrals all-time.
export function reportDefaultPeriod(now = Date.now()): { year: number; month: number | null } {
  return { year: Number(new Date(now + 7 * 3600_000).toISOString().slice(0, 4)), month: null };
}

// Laporan (super admin): Asiko's income and expenses, by month and by category, with an export for the accountant.
export function AdminReports() {
  const [year, setYear] = useState(() => reportDefaultPeriod().year);
  const [month, setMonth] = useState<number | null>(() => reportDefaultPeriod().month);
  const [data, setData] = useState<Data>();
  const [error, setError] = useState('');
  const [kind, setKind] = useState<'income' | 'expense'>('expense');
  const [notice, setNotice] = useState('');
  async function load() {
    try {
      const response = await fetch('/api/admin/ledger?year=' + year, { cache: 'no-store' });
      if (!response.ok) throw Error();
      setData(await response.json()); setError('');
    } catch { setError('Laporan belum bisa dimuat. Muat ulang halaman.'); }
  }
  useEffect(() => { void load(); }, [year]); // eslint-disable-line react-hooks/exhaustive-deps
  const entries = useMemo(() => (data?.entries ?? []).filter(entry => month === null || Number(entry.day.slice(5, 7)) - 1 === month), [data, month]);
  const total = (kind: Entry['kind'], list = entries) => list.filter(entry => entry.kind === kind).reduce((sum, entry) => sum + entry.amount, 0);
  const income = total('income'), expense = total('expense'), net = income - expense;
  const byMonth = months.map((_, index) => {
    const list = (data?.entries ?? []).filter(entry => Number(entry.day.slice(5, 7)) - 1 === index);
    return { income: total('income', list), expense: total('expense', list) };
  });
  const peak = Math.max(1, ...byMonth.flatMap(row => [row.income, row.expense]));
  const byCategory = (kind: Entry['kind']) => Object.entries(entries.filter(entry => entry.kind === kind)
    .reduce<Record<string, number>>((sum, entry) => ({ ...sum, [entry.category]: (sum[entry.category] ?? 0) + entry.amount }), {})).sort((a, b) => b[1] - a[1]);
  const subscribers = Object.entries(data?.subscribers ?? {});
  const recurring = subscribers.reduce((sum, [, row]) => sum + row.revenue, 0);
  const period = month === null ? `Tahun ${year}` : `${monthNames[month]} ${year}`;

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const response = await fetch('/api/admin/ledger', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ day: values.day, kind, category: values.category, amount: Number(values.amount), note: values.note }) });
    if (!response.ok) { setNotice('Periksa tanggal, kategori, dan jumlah.'); return; }
    form.reset(); setNotice((kind === 'income' ? 'Pemasukan' : 'Pengeluaran') + ' dicatat.');
    const day = values.day;
    if (Number(day.slice(0, 4)) !== year) setYear(Number(day.slice(0, 4))); else await load();
  }
  async function remove(entry: Entry) {
    if (!window.confirm(`Hapus ${entry.category} ${rupiah(entry.amount)} (${entry.day})?`)) return;
    const response = await fetch('/api/admin/ledger?id=' + entry.id, { method: 'DELETE' });
    setNotice(response.ok ? 'Catatan dihapus.' : 'Catatan belum bisa dihapus.'); await load();
  }
  function exportCsv() {
    const cell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
    const rows = [['Tanggal', 'Jenis', 'Kategori', 'Jumlah (Rp)', 'Catatan'], ...entries.map(entry => [entry.day, entry.kind === 'income' ? 'Pemasukan' : 'Pengeluaran', entry.category, entry.amount, entry.note])];
    const blob = new Blob(['﻿' + rows.map(row => row.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob); link.download = `laporan-asiko-${year}${month === null ? '' : '-' + String(month + 1).padStart(2, '0')}.csv`;
    link.click(); URL.revokeObjectURL(link.href);
  }

  if (error) return <p className="work-notice" role="alert">{error}</p>;
  if (!data) return <p className="compact-help" role="status">Memuat laporan…</p>;
  return <>
    {notice && <p className="work-notice" role="status">{notice}</p>}
    <p className="compact-help">Laporan hanya menghitung transaksi yang tercatat pada periode terpilih
      (bawaan: setahun penuh waktu Jakarta). Angka Affiliate berbeda makna: “Referral terdaftar” dihitung
      sepanjang waktu, dan komisi affiliate baru masuk Pengeluaran Laporan saat pencairan ditandai lunas —
      bukan saat referral mendaftar atau komisi masih ditahan/diminta.</p>
    <div className="report-filters">
      <label className="filter">Tahun<select value={year} onChange={event => setYear(Number(event.target.value))}>{Array.from({ length: 6 }, (_, index) => new Date().getFullYear() - index).map(value => <option key={value}>{value}</option>)}</select></label>
      <div className="seg" role="group" aria-label="Bulan"><button type="button" aria-pressed={month === null} onClick={() => setMonth(null)}>Setahun</button>
        {months.map((label, index) => <button type="button" key={label} aria-pressed={month === index} onClick={() => setMonth(index)}>{label}</button>)}</div>
    </div>
    <div className="admin-stats">
      <div className="stat"><div><strong className="nowrap">{rupiah(income)}</strong><span>Pendapatan · {period}</span></div></div>
      <div className="stat"><div><strong className="nowrap">{rupiah(expense)}</strong><span>Pengeluaran · {period}</span></div></div>
      <div className="stat"><div><strong className="nowrap" style={{ color: net < 0 ? 'var(--bad)' : undefined }}>{net < 0 ? '−' : ''}{rupiah(Math.abs(net))}</strong><span>{net < 0 ? 'Rugi bersih' : 'Laba bersih'} · {period}</span></div></div>
      <div className="stat"><div><strong className="nowrap">{rupiah(recurring)}</strong><span>Langganan aktif per bulan</span></div></div>
    </div>

    <section className="work-card">
      <div className="section-title-row"><div><h2>Arus kas {year}</h2><p className="compact-help">Klik bulan untuk melihat rinciannya.</p></div>
        <div className="legend"><span><i style={{ background: 'var(--series-in)' }}/>Pendapatan</span><span><i style={{ background: 'var(--series-out)' }}/>Pengeluaran</span></div></div>
      <div className="cashflow" role="group" aria-label={`Pendapatan dan pengeluaran per bulan ${year}`}>
        {byMonth.map((row, index) => <button type="button" key={index} className="cash-col" aria-pressed={month === index} onClick={() => setMonth(index)}
          aria-label={`${monthNames[index]}: pendapatan ${rupiah(row.income)}, pengeluaran ${rupiah(row.expense)}`}>
          <span className="cash-bars"><i style={{ height: (row.income / peak) * 100 + '%', background: 'var(--series-in)' }}/><i style={{ height: (row.expense / peak) * 100 + '%', background: 'var(--series-out)' }}/></span>
          <small>{months[index]}</small>
          <span className="cash-tip" role="presentation"><b>{monthNames[index]}</b>Pendapatan {rupiah(row.income)}<br/>Pengeluaran {rupiah(row.expense)}<br/>{row.income - row.expense < 0 ? 'Rugi' : 'Laba'} {rupiah(Math.abs(row.income - row.expense))}</span>
        </button>)}
      </div>
      <p className="compact-help cash-axis">Tertinggi {short(peak)}</p>
    </section>

    <div className="grid-2">
      {(['income', 'expense'] as const).map(type => { const rows = byCategory(type); const max = Math.max(1, ...rows.map(row => row[1]));
        return <section className="work-card" key={type}><h2>{type === 'income' ? 'Pendapatan' : 'Pengeluaran'} per kategori</h2><p className="compact-help">{period}</p>
          {rows.length ? <ul className="cat-list">{rows.map(([category, amount]) => <li key={category}><span><b>{category}</b><span className="nowrap">{rupiah(amount)}</span></span>
            <i><em style={{ width: (amount / max) * 100 + '%', background: type === 'income' ? 'var(--series-in)' : 'var(--series-out)' }}/></i></li>)}</ul>
            : <p className="compact-help" style={{ marginTop: 10 }}>Belum ada catatan.</p>}
        </section>; })}
    </div>

    <section className="work-card">
      <h2>Catat transaksi</h2>
      <div className="seg" role="group" aria-label="Jenis" style={{ margin: '8px 0 14px' }}><button type="button" aria-pressed={kind === 'expense'} onClick={() => setKind('expense')}>Pengeluaran</button><button type="button" aria-pressed={kind === 'income'} onClick={() => setKind('income')}>Pemasukan</button></div>
      <form className="form-grid" onSubmit={add} key={kind}>
        <label>Tanggal<input type="date" name="day" defaultValue={today()} required/></label>
        <label>Kategori<select name="category" required>{(kind === 'income' ? incomeCategories : expenseCategories).map(item => <option key={item}>{item}</option>)}</select></label>
        <label>Jumlah (Rp)<input type="number" name="amount" min={1} step={1} required inputMode="numeric" placeholder="150000"/></label>
        <label>Catatan<input name="note" maxLength={300} placeholder={kind === 'income' ? 'Contoh: @tokosenja, Pro 1 bulan' : 'Contoh: VPS bulan Desember'}/></label>
        <div className="full"><button className="btn btn-primary" type="submit"><Plus size={16}/> Simpan {kind === 'income' ? 'pemasukan' : 'pengeluaran'}</button></div>
      </form>
      <p className="compact-help" style={{ marginTop: 10 }}>Pembayaran langganan yang dicatat di menu Pengguna otomatis masuk sebagai pemasukan.</p>
    </section>

    <section className="work-card">
      <div className="section-title-row"><div><h2>Rincian transaksi</h2><p className="compact-help">{period} · {entries.length} catatan</p></div>
        <button type="button" className="btn btn-outline btn-small" onClick={exportCsv} disabled={!entries.length}><Download size={15}/> Unduh CSV</button></div>
      {entries.length ? <ul className="rows">{entries.map(entry => <li className="row" key={entry.id}>
        <span className={'pill ' + (entry.kind === 'income' ? 'pill-ok' : 'pill-plain')}>{entry.kind === 'income' ? 'Masuk' : 'Keluar'}</span>
        <span className="row-body"><span className="row-title">{entry.category}</span><span className="row-meta">{entry.day}{entry.note ? ' · ' + entry.note : ''}</span></span>
        <b className="nowrap">{entry.kind === 'income' ? '+' : '−'}{rupiah(entry.amount)}</b>
        <button type="button" className="icon-btn" onClick={() => void remove(entry)} aria-label={`Hapus ${entry.category} ${entry.day}`}><Trash2 size={16}/></button>
      </li>)}</ul> : <p className="compact-help">Belum ada transaksi di periode ini.</p>}
    </section>

    <section className="work-card">
      <h2>Pelanggan aktif per paket</h2>
      <ul className="rows">{plans.filter(plan => plan.price > 0).map(plan => { const row = data.subscribers[plan.id] ?? { paid: 0, gift: 0, revenue: 0 };
        return <li className="row" key={plan.id}><span className="row-body"><span className="row-title">{plan.name}</span><span className="row-meta">{row.paid} berbayar · {row.gift} gratis dari admin</span></span><b className="nowrap">{rupiah(row.revenue)}/bln</b></li>; })}</ul>
    </section>
  </>;
}
