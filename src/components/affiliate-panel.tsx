'use client';
import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { rupiah } from '@/lib/plans';

type Status = { code: string | null; rateBps: number; holdDays: number; minPayout: number; referrals: number;
  pending: number; available: number; paid: number; requested?: number;
  adminPayouts?: { id: string; amount: number; requestedAt: number; affiliate: string }[];
  commissions: { amount: number; availableAt: number; createdAt: number; state: string }[];
  payouts: { id: string; amount: number; status: string; requestedAt: number; paidAt: number | null }[] };

// The real affiliate program: server code + referral link, commissions from referrals' first paid plan.
export function AffiliatePanel({ copy, superAdmin = false }: { copy: (text: string, label: string) => Promise<void>; superAdmin?: boolean }) {
  const [status, setStatus] = useState<Status>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { fetch('/api/affiliate', { cache: 'no-store' }).then(async r => {
      if (!r.ok) throw Error('load');
      const value = await r.json();
      // Code is created automatically on first open (idempotent server-side):
      // an empty affiliate page with a manual button read as broken.
      if (!value.code) {
        const made = await fetch('/api/affiliate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'code' }) });
        if (made.ok) return made.json();
      }
      return value;
    }).then(value => value && setStatus(value)).catch(() => setNotice('Data affiliate belum bisa dimuat. Muat ulang halaman.')); }, []);
  async function act(action: 'code' | 'payout') {
    setBusy(true); setNotice('');
    try {
      const response = await fetch('/api/affiliate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
      const value = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(value.message ?? 'Belum berhasil. Coba lagi.');
      setStatus(value);
      setNotice(action === 'code' ? 'Kode affiliate aktif. Bagikan tautannya.' : 'Permintaan pencairan tercatat. Admin mentransfer lalu menandainya lunas.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Belum berhasil. Coba lagi.'); }
    finally { setBusy(false); }
  }
  async function markPaid(payoutId: string) {
    if (!window.confirm('Sudah transfer ke affiliate? Tandai pencairan ini lunas dan catat sebagai pengeluaran di Laporan.')) return;
    setBusy(true); setNotice('');
    try {
      const response = await fetch('/api/affiliate', { method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ payoutId }) });
      if (!response.ok) throw Error('Belum berhasil ditandai lunas. Coba lagi.');
      const fresh = await fetch('/api/affiliate', { cache: 'no-store' });
      if (fresh.ok) setStatus(await fresh.json());
      setNotice('Pencairan ditandai lunas dan tercatat di Laporan sebagai pengeluaran komisi affiliate.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Belum berhasil. Coba lagi.'); }
    finally { setBusy(false); }
  }
  const link = status?.code ? `${location.origin}/register?ref=${status.code}` : '';
  return <section className="work-card"><h2>Program affiliate Asiko</h2>
    <p>Ajak seller, affiliator, atau pemilik usaha lain memakai Asiko. Komisi {status ? `${status.rateBps / 100}%` : ''} satu tingkat dari pembayaran pertama referral yang mendaftar lewat tautan Anda.</p>
    <div className="aff-tiles">
      <div className="aff-tile"><b>{status ? `${status.rateBps / 100}%` : '—'}</b><span>Komisi pembayaran pertama</span></div>
      <div className="aff-tile"><b>{status ? `${status.holdDays} hari` : '—'}</b><span>Masa tahan komisi</span></div>
      <div className="aff-tile"><b>{status ? rupiah(status.minPayout) : '—'}</b><span>Minimal pencairan</span></div>
    </div>
    {notice && <p className="work-notice" role="status">{notice}</p>}
    {!status ? <p className="compact-help" role="status">{notice ? 'Data affiliate belum terbaca — ini bukan berarti kode belum ada. Muat ulang halaman.' : 'Memuat…'}</p> : status.code ? <>
      <div className="aff-code"><div><span className="compact-help">Kode affiliate Anda</span><br/><strong>{status.code}</strong>
        <br/><span className="compact-help">{link}</span></div>
        <span className="btn-row">
          <button type="button" className="btn btn-outline btn-small" onClick={() => void copy(link, 'Tautan affiliate')}><Copy size={15}/> Salin tautan</button>
          <button type="button" className="btn btn-outline btn-small" onClick={() => void copy(status.code!, 'Kode affiliate')}><Copy size={15}/> Salin kode</button>
        </span></div>
      <div className="aff-tiles">
        <div className="aff-tile"><b>{status.referrals}</b><span>Referral terdaftar (sepanjang waktu, bukan periode Laporan)</span></div>
        <div className="aff-tile"><b>{rupiah(status.pending)}</b><span>Komisi ditahan</span></div>
        <div className="aff-tile"><b>{rupiah(status.available)}</b><span>Bisa dicairkan</span></div>
        <div className="aff-tile"><b>{rupiah(status.requested ?? 0)}</b><span>Diminta, menunggu transfer</span></div>
        <div className="aff-tile"><b>{rupiah(status.paid)}</b><span>Lunas dibayar</span></div>
      </div>
      <p><button type="button" className="btn btn-primary" disabled={busy || status.available < status.minPayout} onClick={() => void act('payout')}>
        {busy ? 'Memproses…' : `Minta pencairan ${rupiah(status.available)}`}</button>
        {status.available < status.minPayout && <span className="compact-help"> Minimal {rupiah(status.minPayout)}.</span>}</p>
      {!!status.commissions.length && <><h3>Riwayat komisi</h3><ul className="compact-list">{status.commissions.map((item, index) =>
        <li key={index}>{rupiah(item.amount)} · {item.state === 'paid' ? 'lunas dibayar' : item.state === 'payout_requested' ? 'diminta, menunggu transfer admin' : item.state === 'available' ? 'bisa dicairkan' : `ditahan sampai ${new Date(item.availableAt).toLocaleDateString('id-ID', { dateStyle: 'medium' })}`}</li>)}</ul></>}
      {!!status.payouts.length && <><h3>Riwayat pencairan</h3><ul className="compact-list">{status.payouts.map(item =>
        <li key={item.id}>{rupiah(item.amount)} · {item.status === 'paid' ? 'lunas' : 'menunggu transfer admin'} · {new Date(item.requestedAt).toLocaleDateString('id-ID', { dateStyle: 'medium' })}</li>)}</ul></>}
    </> : <p><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act('code')}>{busy ? 'Membuat…' : 'Buat kode affiliate'}</button></p>}
    {superAdmin && !!status?.adminPayouts?.length && <><h3>Pencairan menunggu transfer (super admin)</h3>
      <p className="compact-help">Transfer dulu ke affiliate, lalu tandai lunas: pengeluaran komisi masuk Laporan pada hari ditandai lunas.</p>
      <ul className="compact-list">{status.adminPayouts.map(item =>
        <li key={item.id}>{rupiah(item.amount)} · {item.affiliate} · diminta {new Date(item.requestedAt).toLocaleDateString('id-ID', { dateStyle: 'medium' })}
          {' '}<button type="button" className="btn btn-primary btn-small" disabled={busy}
            onClick={() => void markPaid(item.id)}>Tandai lunas</button></li>)}</ul></>}
  </section>;
}
