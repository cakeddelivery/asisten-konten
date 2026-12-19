import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowUpRight } from 'lucide-react';
import { AuthShell, GoogleButton } from '@/components/auth-shell';
import { PasswordInput } from '@/components/password-input';
import { plans, rupiah } from '@/lib/plans';
import { accessMode } from '@/lib/private-access';
import { safeNext } from '@/lib/sign-in';
import { googleConfigured } from '@/lib/google-auth';

const signInErrors: Record<string,string> = {
  invalid: 'Username atau kata sandi salah.',
  blocked: 'Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.',
  unavailable: 'Login belum dikonfigurasi di server.',
  suspended: 'Akun ini sedang dinonaktifkan. Hubungi admin Asiko.',
  google_unconfigured: 'Login Google belum diaktifkan di server.',
  google_cancelled: 'Login Google dibatalkan.',
  google_failed: 'Login Google gagal. Coba lagi.',
};
const titles: Record<string,string> = {login:'Masuk ke Asiko',register:'Daftar Asiko',reset:'Lupa kata sandi',checkout:'Pilih paket Asiko',admin:'Panel admin Asiko'};

export default async function Entry({params,searchParams}: {params:Promise<{entry:string}>;searchParams:Promise<{plan?:string;next?:string;error?:string;keluar?:string;ref?:string}>}) {
  const {entry} = await params;
  const {plan, next, error, keluar, ref} = await searchParams;
  if (!Object.hasOwn(titles,entry)) notFound();
  const mode = accessMode();
  const google = mode === 'private' && googleConfigured();
  const target = safeNext(next);
  const googleHref = '/api/auth/google?next=' + encodeURIComponent(target) + (entry === 'register' && ref && /^ASKO[A-F0-9]{8}$/i.test(ref) ? '&ref=' + encodeURIComponent(ref.toUpperCase()) : '');
  if (entry === 'admin') redirect('/dashboard/users');
  const selected = plans.find(item=>item.id===plan && item.price > 0);

  if (mode === 'private' && entry === 'login') return <AuthShell>
    <section className="auth-card">
      <div><h1>Masuk ke Asiko</h1><p className="compact-help" style={{marginTop:8}}>Pakai akun Google, atau username dan kata sandi Anda.</p></div>
      {keluar && <p role="status" className="auth-ok">Anda sudah keluar.</p>}
      {error && <p role="alert" className="auth-alert">{signInErrors[error] ?? 'Login gagal. Coba lagi.'}</p>}
      {google && <><GoogleButton href={googleHref} label="Masuk dengan Google"/><p className="auth-or"><span>atau</span></p></>}
      <form method="post" action="/api/auth/login" className="form-grid">
        <input type="hidden" name="next" value={target}/>
        <label className="full">Username atau email<input name="username" autoComplete="username" required maxLength={254} autoCapitalize="none" spellCheck={false}/></label>
        <label className="full">Kata sandi<PasswordInput/></label>
        <button type="submit" className="btn btn-primary btn-lg">Masuk</button>
      </form>
      <div className="entry-links"><Link href="/register">Belum punya akun? Daftar</Link><Link href="/reset">Lupa kata sandi</Link></div>
    </section>
  </AuthShell>;

  if (mode === 'private' && entry === 'register') return <AuthShell>
    <section className="auth-card">
      <div><h1>Daftar Asiko</h1><p className="compact-help" style={{marginTop:8}}>Mulai dengan paket Free: {plans[0].videos} video per bulan. Daftar memakai akun Google, lalu lengkapi nama, WhatsApp, username, dan kata sandi.</p></div>
      {error && <p role="alert" className="auth-alert">{signInErrors[error] ?? 'Pendaftaran gagal. Coba lagi.'}</p>}
      {google ? <GoogleButton href={googleHref} label="Daftar dengan Google"/> : <p className="auth-alert">Pendaftaran dengan Google belum diaktifkan di server.</p>}
      <p className="compact-help">Dengan mendaftar, Anda menyetujui <Link className="text-link" href="/legal/terms">syarat</Link> dan <Link className="text-link" href="/legal/privacy">kebijakan privasi</Link> Asiko.</p>
      <div className="entry-links"><Link href="/login">Sudah punya akun? Masuk</Link></div>
    </section>
  </AuthShell>;

  return <AuthShell>
    <section className="auth-card">
      <h1>{titles[entry]}</h1>
      {entry==='checkout' ? <>
        {selected&&<p><strong>{selected.name}</strong> · <span className="nowrap">{rupiah(selected.price)}</span> per bulan</p>}
        <p>Pembayaran memakai transfer bank atau QRIS. Admin Asiko mengirim detail pembayaran dan invoice ke WhatsApp dan email akun Anda, lalu mengaktifkan paket setelah pembayaran dikonfirmasi.</p>
        <Link href="/dashboard/billing" className="btn btn-primary btn-lg">Kembali ke paket <ArrowUpRight size={16}/></Link>
      </> : entry==='reset' ? <>
        <p>Masuk dengan akun Google yang Anda pakai saat mendaftar, lalu buat kata sandi baru di <b>Akun &amp; koneksi → Identitas akun</b>.</p>
        {google ? <GoogleButton href={googleHref} label="Masuk dengan Google"/> : <Link href="/login" className="btn btn-primary btn-lg">Ke halaman masuk</Link>}
        <div className="entry-links"><Link href="/login">Kembali ke halaman masuk</Link></div>
      </> : <>
        <p>Ruang kerja ini berjalan tanpa server. Data tersimpan di browser ini saja.</p>
        <Link href="/dashboard" className="btn btn-primary btn-lg">Buka ruang kerja <ArrowUpRight size={16}/></Link>
        <div className="entry-links">{entry==='login'?<Link href="/register">Daftar</Link>:<Link href="/login">Kembali ke halaman masuk</Link>}</div>
      </>}
    </section>
  </AuthShell>;
}
