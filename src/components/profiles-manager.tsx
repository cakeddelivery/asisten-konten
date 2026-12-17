'use client';
import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';

type Profile = { id: string; name: string; persona: string; tiktokAccountId?: string; tiktokUsername?: string; binding?: 'locked' | 'mismatch' | 'unlinked'; drafts: number; products: number };
const personaNames: Record<string, string> = { SELLER: 'Seller', AFFILIATOR: 'Affiliator', SERVICE: 'Bisnis jasa', UMKM_OFFLINE: 'UMKM offline' };

// Every business profile of the account, with the one open now; switch to another or remove an empty one.
export function ProfilesManager({ tiktokNames = {} }: { tiktokNames?: Record<string, string> }) {
  const [data, setData] = useState<{ profiles: Profile[]; active: string; limit: number }>();
  const [message, setMessage] = useState('');
  useEffect(() => { fetch('/api/profiles', { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined).then(value => value && setData(value)).catch(() => undefined); }, []);
  async function send(method: string, url: string, body?: object) {
    setMessage('');
    const response = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined }).catch(() => undefined);
    const value = await response?.json().catch(() => ({}));
    if (!response?.ok) { setMessage(value?.message ?? 'Belum berhasil. Coba lagi.'); return; }
    location.reload();
  }
  if (!data) return null;
  return <section className="work-card" aria-labelledby="profiles-heading">
    <div className="section-title-row"><div><h2 id="profiles-heading">Semua profil</h2>
      <p className="compact-help">Setiap profil punya persona, akun TikTok, produk, brief, dan konten sendiri. {data.profiles.length} dari {data.limit} profil di paket Anda. Tambah profil dari tombol profil di kanan atas.</p></div></div>
    {message && <p className="work-notice" role="alert">{message}</p>}
    <ul className="profile-list">{data.profiles.map(item => <li key={item.id} data-active={item.id === data.active}>
      <span className="avatar">{item.name.charAt(0).toUpperCase()}</span>
      <div className="profile-list-main"><strong>{item.name}</strong>{item.binding === 'mismatch' && <span className="pill pill-warn">Binding tidak sinkron</span>}<small>{personaNames[item.persona] ?? item.persona} · {item.tiktokUsername ? '@' + item.tiktokUsername : item.tiktokAccountId ? (tiktokNames[item.tiktokAccountId] ?? 'TikTok tersambung') : 'belum ada TikTok'}{item.binding === 'locked' && item.tiktokAccountId ? ' · terkunci/sinkron' : ''} · {item.products} produk · {item.drafts} konten</small></div>
      {item.id === data.active ? <span className="pill pill-ok">Sedang dibuka</span>
        : <button type="button" className="btn btn-outline btn-small" onClick={() => send('PATCH', '/api/profiles', { id: item.id })}>Buka</button>}
      {item.binding === 'mismatch' && <a className="btn btn-outline btn-small" href="/dashboard/settings#tiktok">Pilih akun</a>}
      {data.profiles.length > 1 && <button type="button" className="btn btn-ghost btn-small" disabled={!!(item.drafts || item.products)} aria-label={'Hapus ' + item.name} title={item.drafts || item.products ? 'Hapus brief dan produknya dulu' : 'Hapus profil'}
        onClick={() => { if (window.confirm(`Hapus profil ${item.name}?`)) void send('DELETE', '/api/profiles?id=' + encodeURIComponent(item.id)); }}><Trash2 size={15}/></button>}
    </li>)}</ul>
  </section>;
}
