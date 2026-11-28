import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowUpRight } from 'lucide-react';
import { Logo } from '@/components/ui';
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
  // On a private AsKO the sign-in page is a real form for the owner (see /api/auth/login).
  if (entry === 'login' && accessMode() === 'private') return <main className="entry-page container">
    <Logo/>
    <section className="work-card">
      <h1>Masuk ke AsKO</h1>
      {keluar && <p role="status">Anda sudah keluar.</p>}
      {error && <p role="alert">{signInErrors[error] ?? 'Login gagal. Coba lagi.'}</p>}
      <form method="post" action="/api/auth/login" className="form-grid">
        <input type="hidden" name="next" value={safeNext(next)}/>
        <label className="full">Username<input name="username" autoComplete="username" required maxLength={200} autoFocus/></label>
        <label className="full">Kata sandi<input name="password" type="password" autoComplete="current-password" required maxLength={1024}/></label>
        <button type="submit" className="btn btn-dark">Masuk</button>
      </form>
    </section>
  </main>;
  const selected = plans.find(item=>item.id===plan && item.price > 0);
  const titles: Record<string,string> = {login:'Masuk ke AsKO',register:'Mulai dengan AsKO',reset:'Reset kata sandi',checkout:'Pilih paket AsKO',admin:'Panel admin AsKO'};
  if (!Object.hasOwn(titles,entry)) notFound();
  return <main className="entry-page container">
    <Logo/>
    <section className="work-card">
      <span className="tag">PRATINJAU MVP</span>
      <h1>{titles[entry]}</h1>
      {entry==='checkout' ? <>
        {selected&&<p><strong>{selected.name}</strong> · {rupiah(selected.price)} per bulan</p>}
        <p>Transfer dan QRIS akan tersedia setelah rekening tujuan, penyimpanan privat, dan verifikasi pembayaran dikonfigurasi.</p>
        <Link href="/dashboard/billing" className="btn btn-dark">Lihat paket <ArrowUpRight size={16}/></Link>
      </> : entry==='admin' ? <>
        <p>Panel produksi membutuhkan autentikasi admin dan izin per peran. Pratinjau ini tidak memuat data pengguna atau pembayaran.</p>
        <ul><li>SUPPORT · metadata dan tiket</li><li>BILLING · pembayaran dan komisi, maksimal 50 konfirmasi per hari</li><li>OPERATOR · status antrean dan worker</li><li>SUPER · pengelolaan peran</li></ul>
        <p>Akses ke data pengguna wajib menyertakan alasan minimal 10 karakter dan akan tercatat di riwayat dukungan.</p>
        <Link href="/dashboard/settings" className="btn btn-outline">Lihat riwayat demo</Link>
      </> : <>
        <p>{entry==='reset'?'Pengiriman tautan reset memerlukan layanan email dan akun produksi.':'Registrasi dan login produksi belum tersedia. Anda bisa mencoba ruang kerja di browser ini.'}</p>
        <Link href="/dashboard" className="btn btn-dark">Buka ruang kerja demo <ArrowUpRight size={16}/></Link>
        <div className="entry-links">{entry==='login'?<><Link href="/register">Mulai gratis</Link><Link href="/reset">Lupa kata sandi</Link></>:<Link href="/login">Kembali ke halaman masuk</Link>}</div>
      </>}
    </section>
  </main>;
}
