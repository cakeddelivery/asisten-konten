'use client';

import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { StaleTikTokPreviewItem } from '@/lib/stale-tiktok-account';

// Admin-only removal for stale browser TikTok accounts that "Lepas akun
// ini" could not clear. Each account shows its impact and blockers first;
// deletion needs a second explicit confirmation click per account.
export function StaleTikTokAccounts() {
  const [accounts, setAccounts] = useState<StaleTikTokPreviewItem[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    const response = await fetch('/api/production/stale-tiktok-account', { cache: 'no-store' });
    if (!response.ok) throw new Error('preview_failed');
    return (await response.json() as { accounts: StaleTikTokPreviewItem[] }).accounts;
  }, []);

  useEffect(() => {
    let alive = true;
    load().then(value => { if (alive) setAccounts(value); }).catch(() => { if (alive) setAccounts(null); });
    return () => { alive = false; };
  }, [load]);

  if (!accounts?.length) return null;

  const remove = async (item: StaleTikTokPreviewItem) => {
    if (!item.removable || busy) return;
    setBusy(item.accountRef);
    setMessage('');
    try {
      const response = await fetch('/api/production/stale-tiktok-account', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true, accountRef: item.accountRef }),
      });
      const result = await response.json().catch(() => ({})) as { code?: string };
      if (!response.ok) throw new Error(result.code ?? 'remove_failed');
      setMessage(`Akun ${item.accountLabel} sudah dilepas: pengaturan produksi/Autopilot, tautan profil, dan slot akun itu dibersihkan. Draft dan produk tidak dihapus.`);
      setAccounts(await load());
      window.setTimeout(() => window.location.reload(), 900);
    } catch {
      setMessage(`Akun ${item.accountLabel} belum bisa dilepas karena datanya berubah atau masih terpakai. Periksa alasan per akun di bawah.`);
      try { setAccounts(await load()); } catch { /* keep last preview */ }
    } finally {
      setBusy('');
    }
  };

  return <section className="work-card compact-status failed-videos" role="region" aria-label="Lepas akun TikTok stale">
    <span className="pill pill-bad">{accounts.length} akun TikTok stale</span>
    <p className="compact-help">
      Akun Chrome connector yang tidak terlihat lebih dari 24 jam. Melepasnya menghapus pengaturan
      produksi/Autopilot, tautan profil bisnis, dan slot akun itu saja. Draft sehat, terjadwal,
      sudah tayang, dan produk tidak dihapus; akun yang masih terpakai draft sehat, job aktif,
      atau OAuth diblokir dengan alasannya.
    </p>
    {!open
      ? <button type="button" className="btn btn-small btn-outline" onClick={() => setOpen(true)}>
          <Trash2 size={15}/> Lepas/hapus akun TikTok stale
        </button>
      : accounts.map(item => <div key={item.accountRef} className="pc-pop-item" data-failed>
          <p className="compact-help">
            <b>{item.accountLabel}</b>
            {item.seenAt > 0 && <> · terakhir terlihat {new Date(item.seenAt).toLocaleString('id-ID')}</>}
            {item.machine && <> · {item.machine}{item.profileId ? `/${item.profileId}` : ''}</>}
            {item.active && ' · sedang akun aktif'}
          </p>
          <ul className="compact-help">
            <li>{item.productionProfiles} pengaturan produksi{item.autopilot ? ' (Autopilot aktif, akan berhenti)' : ''}</li>
            <li>Tautan profil bisnis: {item.linkedProfiles.length ? item.linkedProfiles.join(', ') : 'tidak ada'}</li>
            <li>{item.slots} slot TikTok · {item.errorDrafts} draft error (isinya tetap, target akunnya dilepas)</li>
            {item.blockers.map(reason => <li key={reason}>Tidak bisa dilepas: {reason}</li>)}
          </ul>
          {item.removable && <button type="button" className="btn btn-small btn-primary" disabled={!!busy}
            onClick={() => void remove(item)}>
            <Trash2 size={15}/> {busy === item.accountRef ? 'Melepas…' : `Ya, lepas ${item.accountLabel}`}
          </button>}
        </div>)}
    {open && <button type="button" className="btn btn-small btn-outline" disabled={!!busy} onClick={() => setOpen(false)}>
      Batal
    </button>}
    {message && <p role="status" className="compact-help">{message}</p>}
  </section>;
}
