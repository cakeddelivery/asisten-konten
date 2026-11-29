import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { AuthShell } from '@/components/auth-shell';
import { IdentityForm } from '@/components/identity-form';
import { profileComplete, suggestUsername } from '@/lib/accounts';
import { accessMode, currentAccount } from '@/lib/private-access';
import { safeNext } from '@/lib/sign-in';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Identitas akun · Asiko' };

// Identity form. Required once after the first Google sign-in; reachable later from Akun to edit.
export default async function Daftar({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (accessMode() !== 'private') notFound();
  const account = currentAccount(await headers());
  if (!account) redirect('/login');
  if (account.id === 'owner') redirect('/dashboard');
  const next = safeNext((await searchParams).next);
  const complete = profileComplete(account);
  return <AuthShell>
    <section className="auth-card">
      <div>
        <h1>{complete ? 'Identitas akun' : 'Lengkapi identitas Anda'}</h1>
        <p className="compact-help" style={{ marginTop: 8 }}>{complete ? 'Ubah data akun Anda.' : 'Satu langkah lagi sebelum masuk ke dashboard. Semua kolom wajib diisi.'}</p>
      </div>
      <IdentityForm email={account.email} fullName={account.fullName ?? ''} whatsapp={account.whatsapp ?? ''}
        username={account.username ?? suggestUsername(account.email)} hasPassword={account.hasPassword} next={next}/>
      <div className="entry-links">{complete && <Link href="/dashboard/settings">Kembali ke Akun</Link>}<form method="post" action="/api/auth/logout" style={{ display: 'inline' }}><button type="submit" className="btn-text" style={{ textDecoration: 'underline', textUnderlineOffset: 4, fontWeight: 400 }}>Keluar</button></form></div>
    </section>
  </AuthShell>;
}
