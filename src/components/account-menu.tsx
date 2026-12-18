'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, LogOut, Plus, Settings, UserRound, X } from 'lucide-react';

type Profile = { id: string; name: string; persona: string; tiktokAccountId?: string; drafts: number; products: number };
const personaNames: Record<string, string> = { SELLER: 'Seller', AFFILIATOR: 'Affiliator', SERVICE: 'Bisnis jasa', UMKM_OFFLINE: 'UMKM offline' };
const initial = (name: string) => (name || 'A').trim().charAt(0).toUpperCase();

// The button at the top right: the business profile you are working in. Like Google's account menu, it switches
// between profiles (each with its own persona, TikTok account, briefs and content) and adds new ones.
export function AccountMenu({ profileName, persona, username, label, privateMode, tiktokNames = {} }: {
  profileName: string; persona: string; username?: string; label: string; privateMode: boolean; tiktokNames?: Record<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ profiles: Profile[]; active: string; limit: number; warnings?: Record<string, number> }>();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    if (privateMode && !data) fetch('/api/profiles', { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined).then(value => value && setData(value)).catch(() => undefined);
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open, data, privateMode]);
  async function send(method: string, body: object) {
    setBusy(true); setError('');
    const response = await fetch('/api/profiles', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined);
    const value = await response?.json().catch(() => ({}));
    if (!response?.ok) { setBusy(false); setError(value?.message ?? 'Belum berhasil. Coba lagi.'); return; }
    // The dashboard shows one profile at a time: load it fresh.
    location.reload();
  }
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void send('POST', { name: String(form.get('profileName') ?? ''), persona: String(form.get('profilePersona') ?? 'SELLER') });
  }
  const others = data?.profiles.filter(item => item.id !== data.active) ?? [];
  const full = data ? data.profiles.length >= data.limit : false;
  return <div className="account-menu" ref={box}>
    <button type="button" className="topbar-profile" aria-haspopup="dialog" aria-expanded={open} aria-label={`Profil bisnis ${profileName}, ketuk untuk ganti profil`} onClick={() => setOpen(value => !value)}>
      <span className="avatar">{initial(profileName)}</span><span className="topbar-profile-name">{profileName}</span> <small>· {personaNames[persona] ?? persona}</small>
    </button>
    {open && <div className="account-pop" role="dialog" aria-label="Profil bisnis">
      <button type="button" className="account-close" aria-label="Tutup" onClick={() => setOpen(false)}><X size={18}/></button>
      <p className="account-email">{username ? '@' + username : 'Ruang kerja'} · {label}</p>
      <span className="account-big">{initial(profileName)}</span>
      <p className="account-hello">{profileName}</p>
      <p className="account-plan">{personaNames[persona] ?? persona}{(() => { const me = data?.profiles.find(item => item.id === data.active); return me?.tiktokAccountId ? ' · ' + (tiktokNames[me.tiktokAccountId] ?? 'TikTok tersambung') : me ? ' · belum ada akun TikTok' : ''; })()}</p>
      <Link href="/dashboard/settings#profil" className="btn btn-outline account-manage" onClick={() => setOpen(false)}><Settings size={16}/> Kelola profil ini</Link>
      {privateMode && <div className="account-list">
        {others.map(item => <button type="button" key={item.id} className="account-row" disabled={busy} onClick={() => send('PATCH', { id: item.id })}>
          <span className="avatar">{initial(item.name)}</span>
          <span><b>{item.name}</b>{(data?.warnings?.[item.id] ?? 0) > 0 && <span className="chip-badge" title={data!.warnings![item.id] + ' peringatan di profil ini'}>{data!.warnings![item.id]}</span>}<small>{personaNames[item.persona] ?? item.persona} · {item.tiktokAccountId ? (tiktokNames[item.tiktokAccountId] ?? 'TikTok tersambung') : 'belum ada TikTok'} · {item.drafts} konten{(data?.warnings?.[item.id] ?? 0) > 0 ? ` · ${data!.warnings![item.id]} peringatan` : ''}</small></span>
        </button>)}
        {data && !adding && <button type="button" className="account-row" disabled={busy || full} onClick={() => setAdding(true)}>
          <span className="avatar account-add"><Plus size={18}/></span>
          <span><b>Tambah profil</b><small>{full ? `Batas paket: ${data.limit} profil` : `${data.profiles.length} dari ${data.limit} profil`}</small></span></button>}
        {adding && <form className="account-add-form" onSubmit={add}>
          <input name="profileName" required maxLength={80} placeholder="Nama profil, mis. Kopi Pagi" aria-label="Nama profil" autoFocus/>
          <select name="profilePersona" aria-label="Persona" defaultValue="SELLER">{Object.entries(personaNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select>
          <div><button className="btn btn-primary btn-small" type="submit" disabled={busy}><Check size={15}/> Buat & pindah</button><button className="btn btn-ghost btn-small" type="button" onClick={() => setAdding(false)}>Batal</button></div>
        </form>}
        {error && <p className="account-error" role="alert">{error}</p>}
        <Link href="/dashboard/settings#akun" className="account-row" onClick={() => setOpen(false)}><span className="avatar account-add"><UserRound size={17}/></span><span><b>Akun Asiko</b><small>Identitas, paket, keamanan</small></span></Link>
        <form method="post" action="/api/auth/logout"><input type="hidden" name="scope" value="all"/><button type="submit" className="account-row"><span className="avatar account-add"><LogOut size={17}/></span><span><b>Keluar</b></span></button></form>
      </div>}
      <p className="account-foot"><Link href="/legal/privacy">Kebijakan Privasi</Link> · <Link href="/legal/terms">Syarat Layanan</Link></p>
    </div>}
  </div>;
}
