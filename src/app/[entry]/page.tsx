import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowUpRight, Check } from 'lucide-react';
import { Logo, Monogram, ThemeToggle } from '@/components/ui';
import { PasswordInput } from '@/components/password-input';
import { plans, rupiah } from '@/lib/plans';
import { accessMode } from '@/lib/private-access';
import { safeNext } from '@/lib/sign-in';

const signInErrors: Record<string,string> = {
  invalid: 'Username atau kata sandi salah.',
  blocked: 'Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.',
  unavailable: 'Login belum dikonfigurasi di server.',
};

export default async function Entry({params,searchParams}: {params:Promise<{entry:string}>;searchParams:Promise<{plan?:string;next?:string;error?:string;keluar?:string}>}) {
  const {entry} = await params;
  const {plan, next, error, keluar} = await searchParams;
  // On a private Asiko the sign-in page is a real form for the owner (see /api/auth/login).
  if (entry === 'login' && accessMode() === 'private') return <AuthShell>
    <section className="auth-card">
      <div><h1>Masuk ke Asiko</h1><p className="compact-help" style={{marginTop:8}}>Ruang kerja privat untuk pemilik akun.</p></div>
      {keluar && <p role="status" className="auth-ok">Anda sudah keluar.</p>}
      {error && <p role="alert" className="auth-alert">{signInErrors[error] ?? 'Login gagal. Coba lagi.'}</p>}
      <form method="post" action="/api/auth/login" className="form-grid">
        <input type="hidden" name="next" value={safeNext(next)}/>
        <label className="full">Username<input name="username" autoComplete="username" required maxLength={200} autoFocus/></label>
        <label className="full">Kata sandi<PasswordInput/></label>
        <button type="submit" className="btn btn-primary btn-lg">Masuk</button>
      </form>
      <div className="entry-links"><Link href="/">Kembali ke beranda</Link></div>
    </section>
  </AuthShell>;
  const selected = plans.find(item=>item.id===plan && item.price > 0);
  const titles: Record<string,string> = {login:'Masuk ke Asiko',register:'Mulai dengan Asiko',reset:'Reset kata sandi',checkout:'Pilih paket Asiko',admin:'Panel admin Asiko'};
  if (!Object.hasOwn(titles,entry)) notFound();
  return <AuthShell>
    <section className="auth-card">
      <span className="tag">PRATINJAU</span>
      <h1>{titles[entry]}</h1>
      {entry==='checkout' ? <>
        {selected&&<p><strong>{selected.name}</strong> · <span className="nowrap">{rupiah(selected.price)}</span> per bulan</p>}
        <p>Transfer dan QRIS akan tersedia setelah rekening tujuan, penyimpanan privat, dan verifikasi pembayaran dikonfigurasi.</p>
        <Link href="/dashboard/billing" className="btn btn-primary btn-lg">Lihat paket <ArrowUpRight size={16}/></Link>
      </> : entry==='admin' ? <>
        <p>Panel produksi membutuhkan autentikasi admin dan izin per peran. Pratinjau ini tidak memuat data pengguna atau pembayaran.</p>
        <ul><li>SUPPORT · metadata dan tiket</li><li>BILLING · pembayaran dan komisi, maksimal 50 konfirmasi per hari</li><li>OPERATOR · status antrean dan worker</li><li>SUPER · pengelolaan peran</li></ul>
        <p>Akses ke data pengguna wajib menyertakan alasan minimal 10 karakter dan akan tercatat di riwayat dukungan.</p>
        <Link href="/dashboard/settings" className="btn btn-outline">Lihat riwayat demo</Link>
      </> : <>
        <p>{entry==='reset'?'Pengiriman tautan reset memerlukan layanan email dan akun produksi.':'Registrasi dan login produksi belum tersedia. Anda bisa mencoba ruang kerja di browser ini.'}</p>
        <Link href="/dashboard" className="btn btn-primary btn-lg">Buka ruang kerja demo <ArrowUpRight size={16}/></Link>
        <div className="entry-links">{entry==='login'?<><Link href="/register">Mulai gratis</Link><Link href="/reset">Lupa kata sandi</Link></>:<Link href="/login">Kembali ke halaman masuk</Link>}</div>
      </>}
    </section>
  </AuthShell>;
}

function AuthShell({children}:{children:React.ReactNode}) {
  return <div className="auth">
    <aside className="auth-brand">
      <Logo/>
      <div><h2>Satu brief. Video jadi. Tayang tepat waktu.</h2><p>Asiko menulis caption, merender video di PC Anda lewat Google Flow, lalu memposting ke TikTok sesuai jadwal.</p></div>
      <ul className="auth-points"><li><Check size={18}/> Video 10–30 detik, 360p atau 720p</li><li><Check size={18}/> Biaya kredit Flow terlihat sebelum render</li><li><Check size={18}/> Posting privat otomatis sesuai jadwal</li></ul>
      <span className="auth-mark" style={{['--logo-leg' as string]:'#fff'}}><Monogram size={420}/></span>
    </aside>
    <main className="auth-main">
      <div className="auth-top"><Logo/><ThemeToggle/></div>
      {children}
    </main>
  </div>;
}
