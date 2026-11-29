'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { LogOut, Plus, Settings, X } from 'lucide-react';

type Person = { id: string; fullName: string; email: string; username: string; role: string; plan: string; active: boolean };
const planNames: Record<string, string> = { FREE: 'Free', BASIC: 'Basic', PRO: 'Pro', BUSINESS: 'Business' };
const initial = (person: { fullName?: string; email?: string; username?: string }) => (person.fullName || person.username || person.email || 'A').charAt(0).toUpperCase();

// The account button at the top right. Like Google's: who is signed in, manage the account, switch to another
// account signed in to this browser, add one, or sign out.
export function AccountMenu({ name, username, label, privateMode }: { name: string; username?: string; label: string; privateMode: boolean }) {
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<{ current: Person; others: Person[] }>();
  const [switching, setSwitching] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    if (privateMode && !people) fetch('/api/auth/accounts', { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined).then(data => data && setPeople(data)).catch(() => undefined);
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open, people, privateMode]);
  async function switchTo(id: string) {
    setSwitching(id);
    const response = await fetch('/api/auth/switch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) }).catch(() => undefined);
    if (response?.ok) location.href = '/dashboard';
    else { setSwitching(undefined); setPeople(undefined); }
  }
  const me = people?.current;
  return <div className="account-menu" ref={box}>
    <button type="button" className="topbar-profile" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="avatar">{initial({ fullName: name, username })}</span><span className="topbar-profile-name">{username ? '@' + username : name}</span> <small>· {label}</small>
    </button>
    {open && <div className="account-pop" role="dialog" aria-label="Akun">
      <button type="button" className="account-close" aria-label="Tutup" onClick={() => setOpen(false)}><X size={18}/></button>
      <p className="account-email">{me?.email ?? (username ? '@' + username : name)}</p>
      <span className="account-big">{initial(me ?? { fullName: name, username })}</span>
      <p className="account-hello">Halo, {(me?.fullName || name).split(' ')[0]}!</p>
      <p className="account-plan">{me ? (me.role === 'super_admin' ? 'Super admin · semua fitur Business' : 'Paket ' + (planNames[me.plan] ?? me.plan)) : label}</p>
      <Link href="/dashboard/settings#akun" className="btn btn-outline account-manage" onClick={() => setOpen(false)}><Settings size={16}/> Kelola akun Asiko</Link>
      {privateMode && <div className="account-list">
        {people?.others.map(person => <button type="button" key={person.id} className="account-row" disabled={!!switching} onClick={() => switchTo(person.id)}>
          <span className="avatar">{initial(person)}</span>
          <span><b>{person.fullName || '@' + person.username}</b><small>{switching === person.id ? 'Beralih…' : person.email}</small></span>
        </button>)}
        <Link href="/login?next=/dashboard" className="account-row"><span className="avatar account-add"><Plus size={18}/></span><span><b>Tambahkan akun lain</b></span></Link>
        <form method="post" action="/api/auth/logout"><button type="submit" className="account-row"><span className="avatar account-add"><LogOut size={17}/></span><span><b>{people?.others.length ? 'Keluar dari akun ini' : 'Keluar'}</b></span></button></form>
        {!!people?.others.length && <form method="post" action="/api/auth/logout"><input type="hidden" name="scope" value="all"/><button type="submit" className="account-row"><span className="avatar account-add"><LogOut size={17}/></span><span><b>Keluar dari semua akun</b></span></button></form>}
      </div>}
      <p className="account-foot"><Link href="/legal/privacy">Kebijakan Privasi</Link> · <Link href="/legal/terms">Syarat Layanan</Link></p>
    </div>}
  </div>;
}
