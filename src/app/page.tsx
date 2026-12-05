import Link from 'next/link';
import { ArrowRight, ArrowUpRight, BadgeCheck, CalendarDays, Clapperboard, Cpu, Gauge, PenLine, Plus, Send, ShoppingBag, Smartphone, Sparkles, House, LayoutGrid, Store, Star, Users } from 'lucide-react';
import { Logo, Monogram, ThemeToggle } from '@/components/ui';
import { Pricing } from '@/components/pricing';
import { LandingMotion } from '@/components/landing-motion';
import { BrowserMock, PhoneMock, MockThumb, clips, photo } from '@/components/landing-mockups';
import { plans } from '@/lib/plans';
import { testimonials } from '@/lib/testimonials';
import { id } from '@/locales/id';

const free = plans[0];
const links = [['#cara-kerja', id.nav.workflow], ['#fitur', id.nav.features], ['#testimoni', id.nav.testimonials], ['#harga', id.nav.prices], ['#faq', id.nav.faq]] as const;
const marquee = ['Review produk', 'Keranjang kuning', 'Promo toko', 'Menu kuliner', 'Skincare', 'Fashion', 'Bisnis jasa', 'UMKM lokal', 'Edukasi produk', 'Unboxing'];
const steps = [
  { icon: PenLine, title: 'Tulis brief', text: 'Topik, manfaat utama, dan untuk siapa. Cukup tiga hal.' },
  { icon: Sparkles, title: 'Naskah & adegan', text: 'Asiko menulis caption dan membagi video jadi paling banyak 4 klip.' },
  { icon: Cpu, title: 'Render di PC Anda', text: 'Google Flow merender lewat Asiko Connector, lalu klip disambung dan diedit.' },
  { icon: Send, title: 'Tayang di TikTok', text: 'Video diposting otomatis sesuai jadwal, tanpa unggah manual.' },
];
const week = [['Sen', 46, true], ['Sel', 72, true], ['Rab', 30, false], ['Kam', 88, true], ['Jum', 64, true], ['Sab', 96, true], ['Min', 40, false]] as const;

export default function Home() {
  return <div className="lp">
    <LandingMotion/>
    <span className="lp-progress" aria-hidden="true"/>
    <header className="lp-nav">
      <div className="container lp-nav-inner">
        <Logo/>
        <nav className="lp-links" aria-label="Navigasi utama">{links.map(([href, label]) => <a key={href} href={href}>{label}</a>)}</nav>
        <div className="lp-actions">
          <ThemeToggle/>
          <Link className="lp-login" href="/login">{id.nav.login}</Link>
          <Link className="btn btn-primary btn-small" href="/register">{id.nav.start}</Link>
        </div>
      </div>
      <nav className="lp-chips" aria-label="Navigasi utama (mobile)">{links.map(([href, label]) => <a key={href} href={href}>{label}</a>)}<Link href="/login">{id.nav.login}</Link></nav>
    </header>

    <main>
      <section className="lp-hero container">
        <span className="lp-aurora" aria-hidden="true"><i/><i/><i/></span>
        <span className="lp-badge reveal"><b>Baru</b><span>Asisten konten TikTok untuk seller &amp; affiliate</span></span>
        <h1 className="reveal" style={{ ['--d' as string]: 1 }}>Satu brief. <span className="mark">Video jadi.<svg viewBox="0 0 300 20" preserveAspectRatio="none" aria-hidden="true"><path pathLength={1} d="M6 13 Q150 3 294 11"/></svg></span> Tayang tepat waktu.</h1>
        <p className="lp-lead reveal" style={{ ['--d' as string]: 2 }}>Asiko menulis caption, merender video di PC Anda lewat Google Flow, lalu memposting ke TikTok sesuai jadwal. Anda cukup memilih produk dan menulis brief.</p>
        <div className="lp-cta reveal" style={{ ['--d' as string]: 3 }}>
          <Link className="btn btn-primary btn-lg" href="/register">Mulai gratis <ArrowUpRight size={18}/></Link>
          <a className="btn btn-outline btn-lg" href="#cara-kerja">Lihat cara kerja <ArrowRight size={18}/></a>
        </div>
        <p className="lp-note reveal" style={{ ['--d' as string]: 4 }}>Paket Free: {free.videos} video per bulan, {free.profiles} akun TikTok. Tanpa kartu kredit.</p>

        <div className="lp-stage reveal-zoom">
          <span className="lp-stage-glow" aria-hidden="true"/>
          <BrowserMock/>
          <PhoneMock screen="production" toast/>
          <div className="lp-float lp-float-a" aria-hidden="true"><span className="stat-icon"><BadgeCheck size={18}/></span><div>Video sudah tayang<small>@tokoanda · 19.00 WIB · keranjang kuning</small></div></div>
          <div className="lp-float lp-float-b" aria-hidden="true"><span className="stat-icon"><Gauge size={18}/></span><div>Estimasi 30 kredit Flow<small>10 detik · 720p · sebelum render</small></div></div>
        </div>
      </section>

      <div className="lp-marquee" aria-label="Cocok untuk">
        <div className="lp-marquee-track">{[0, 1].map(copy => <div key={copy} style={{ display: 'flex', gap: 40 }} aria-hidden={copy === 1 || undefined}>
          {marquee.map(item => <span key={item}><Monogram size={18} mono="#FF5A00"/>{item}</span>)}
        </div>)}</div>
      </div>

      <section className="lp-section container" aria-label="Fakta produk">
        <div className="lp-facts">
          {[['10–30 dtk', 'Durasi video, maksimal 4 klip'], ['360p · 720p', 'Pilih tajam atau hemat kredit'], ['Otomatis', 'Render dan posting sesuai jadwal'], ['Langsung', 'Tayang di TikTok tanpa unggah manual']].map(([value, label], index) =>
            <div className="lp-fact reveal" style={{ ['--d' as string]: index }} key={value}><b>{value}</b><span>{label}</span></div>)}
        </div>
      </section>

      <section id="cara-kerja" className="lp-section container" style={{ paddingTop: 24 }}>
        <div className="lp-head reveal"><span className="eyebrow">Cara kerja</span><h2>Dari brief ke TikTok dalam empat langkah</h2><p>Semua langkah tercatat di dashboard, jadi Anda selalu tahu video mana yang sedang dirender dan kapan tayang.</p></div>
        <div className="lp-steps" data-observe>
          <span className="lp-steps-line" aria-hidden="true"/>
          {steps.map((step, index) => <div className="lp-step reveal" style={{ ['--d' as string]: index }} key={step.title}>
            <span className="lp-step-icon"><step.icon size={24}/></span><small>LANGKAH {index + 1}</small><h3>{step.title}</h3><p>{step.text}</p>
          </div>)}
        </div>
      </section>

      <section id="fitur" className="lp-section container" style={{ paddingTop: 24 }}>
        <div className="lp-head reveal"><span className="eyebrow">Fitur</span><h2>Semua yang dibutuhkan satu toko untuk konsisten posting</h2></div>
        <div className="bento">
          <article className="bento-card b-wide reveal">
            <span className="stat-icon"><Clapperboard size={20}/></span>
            <h3>Setiap video punya thumbnail dan status</h3>
            <p>Di Produksi, Draft, dan Jadwal Anda melihat sampul videonya: masih di antrean, sedang dirender, siap diputar, atau terjadwal.</p>
            <div className="bento-visual bento-thumbs">{clips.slice(0, 4).map((clip, index) => <MockThumb key={clip.title} clip={clip} index={index}/>)}</div>
          </article>
          <article className="bento-card b-narrow b-dark reveal" style={{ ['--d' as string]: 1 }} data-observe>
            <h3>Kredit terlihat sebelum render</h3>
            <p>Tidak ada kejutan tagihan Flow.</p>
            <div className="bento-visual">
              <div className="credit"><span data-count="30">30</span><small>kredit · 10 dtk 720p</small></div>
              <div className="credit-rows"><div>15 detik · 720p <b>45</b></div><div>30 detik · 360p <b>30</b></div><div>20 detik · 360p <b>20</b></div></div>
            </div>
          </article>
          <article className="bento-card b-mid reveal" data-observe>
            <span className="stat-icon"><CalendarDays size={20}/></span>
            <h3>Jadwal otomatis di jam terbaik</h3>
            <p>Atur berapa video per hari dan jam rekomendasinya. Asiko mengisi slot berikutnya sendiri.</p>
            <div className="bento-visual week">{week.map(([day, height, on], index) => <div key={day} data-on={on || undefined}><i style={{ ['--h' as string]: height, ['--i' as string]: index }}/>{day}</div>)}</div>
          </article>
          <article className="bento-card b-mid reveal" style={{ ['--d' as string]: 1 }}>
            <span className="stat-icon"><ShoppingBag size={20}/></span>
            <h3>Katalog produk & keranjang kuning</h3>
            <p>Simpan produk TikTok Shop dengan ID atau tautannya. Asiko merotasi produk sesuai prioritas yang Anda atur.</p>
            <div className="bento-visual aff-list">{clips.slice(4, 7).map((clip, index) => <div className="aff-item" key={clip.title}>
              <span className="aff-photo" style={{ backgroundImage: `url(${photo(clip.photo, 120)})` }}/>
              <div><strong>{clip.product}</strong><small>Keranjang kuning · TikTok Shop</small></div><b>Rotasi {[50, 30, 20][index]}%</b>
            </div>)}</div>
          </article>
          <article className="bento-card b-narrow b-orange reveal">
            <span className="stat-icon" style={{ background: '#181A1F', color: '#FF5A00' }}><Smartphone size={20}/></span>
            <h3>Kendali penuh dari HP</h3>
            <p>Menu utama selalu di bawah jempol. Sisanya rapi di Lainnya.</p>
            <div className="bento-visual navdemo" aria-hidden="true">
              <span><House size={18}/>Beranda</span><span data-on><Clapperboard size={18}/>Produksi</span><span data-fab><i><Plus size={20}/></i>Buat</span><span><CalendarDays size={18}/>Jadwal</span><span><LayoutGrid size={18}/>Lainnya</span>
            </div>
          </article>
          <article className="bento-card b-wide reveal" style={{ ['--d' as string]: 1 }} data-observe>
            <span className="stat-icon"><Cpu size={20}/></span>
            <h3>PC dan akun Flow terpantau</h3>
            <p>Status PC tampil di setiap halaman. Kalau PC mati, antrean menunggu dan Anda mendapat notifikasi, lalu produksi lanjut sendiri saat PC menyala.</p>
            <div className="bento-visual queue-bars">
              {[['Akun Flow 1', '1.240 kredit', 82], ['Akun Flow 2', '610 kredit', 46], ['Akun Flow 3', '180 kredit', 14]].map(([name, credits, width]) =>
                <div key={name}><span><b>{name}</b><small>{credits}</small></span><i style={{ ['--w' as string]: width + '%' }}/></div>)}
            </div>
          </article>
        </div>
      </section>

      <section className="lp-section container" style={{ paddingTop: 24 }} aria-label="Tampilan di HP">
        <div className="lp-show">
          <span className="lp-show-mark" style={{ ['--logo-leg' as string]: '#fff' }}><Monogram size={420}/></span>
          <div className="lp-head reveal"><span className="eyebrow">Mobile</span><h2>Terang di siang hari, nyaman di malam hari</h2><p>Dashboard yang sama di HP, lengkap dengan mode malam. Pantau render dan jadwal dari mana saja.</p></div>
          <div className="lp-phones reveal-zoom">
            <PhoneMock screen="home" theme="dark"/>
            <PhoneMock screen="production" theme="light"/>
            <PhoneMock screen="schedule" theme="dark"/>
          </div>
        </div>
      </section>

      <section id="testimoni" className="lp-section container" style={{ paddingTop: 24 }}>
        <div className="lp-head reveal"><span className="eyebrow">Testimoni</span><h2>Cerita dari pengguna Asiko</h2></div>
        {testimonials.length ? <div className="lp-quotes">{testimonials.map((item, index) => <figure className="lp-quote reveal" style={{ ['--d' as string]: index }} key={item.handle + index}>
          <div aria-label="Testimoni pengguna" style={{ display: 'flex', gap: 2, color: '#FF5A00' }}>{[0, 1, 2, 3, 4].map(star => <Star key={star} size={16} fill="currentColor"/>)}</div>
          <blockquote>“{item.quote}”</blockquote>
          {item.result && <span className="lp-quote-result">{item.result}</span>}
          <figcaption><span className="avatar">{item.name.charAt(0)}</span><div><b>{item.name}</b><small>{item.handle} · {item.business}</small></div></figcaption>
        </figure>)}</div>
        : <div className="lp-early reveal">
          <span className="stat-icon"><Users size={26}/></span>
          <div><h3>Jadilah cerita pertama di sini</h3><p>Kami hanya menampilkan testimoni asli dari pengguna Asiko, dengan izin mereka. Mulai gratis, dan bagikan hasilnya setelah video pertama Anda tayang.</p></div>
          <Link className="btn btn-primary" href="/register">Mulai gratis <ArrowUpRight size={17}/></Link>
        </div>}
      </section>

      <section id="harga" className="lp-section container" style={{ paddingTop: 24 }}>
        <div className="lp-head reveal"><span className="eyebrow">Harga</span><h2>Mulai gratis, naik paket saat siap</h2><p>Langganan bulanan tanpa kontrak panjang. Kredit Google Flow memakai akun Anda sendiri dan terpisah dari langganan Asiko.</p></div>
        <Pricing/>
      </section>

      <section id="faq" className="lp-section container" style={{ paddingTop: 24 }}>
        <div className="lp-faq">
          <div className="lp-head reveal"><span className="eyebrow">FAQ</span><h2>Pertanyaan yang sering muncul</h2><p>Belum ketemu jawabannya? Daftar gratis dengan akun Google dan coba sendiri.</p><p><Link href="/register" className="text-link">Daftar gratis <ArrowUpRight size={16}/></Link></p></div>
          <div className="faq-list">{id.faq.map((item, index) => <details key={item.q} open={index === 0} className="reveal" style={{ ['--d' as string]: index % 4 }}>
            <summary>{item.q}<Plus size={20}/></summary><p>{item.a}</p>
          </details>)}</div>
        </div>
      </section>

      <section className="container" style={{ paddingBottom: 24 }}>
        <div className="lp-final" data-observe>
          <div><h2>Brief hari ini, tayang nanti malam.</h2><p>Paket Free langsung bisa dipakai: {free.videos} video per bulan untuk mencoba alurnya dari awal sampai tayang.</p></div>
          <div className="btn-row"><Link className="btn btn-dark btn-lg" href="/register">Mulai gratis <ArrowUpRight size={18}/></Link></div>
          <span className="lp-final-mark" aria-hidden="true" style={{ ['--logo-leg' as string]: '#181A1F' }}><Monogram size={300} mono="#181A1F"/></span>
        </div>
      </section>
    </main>

    <footer className="lp-footer container">
      <div className="lp-footer-top">
        <div><Logo/><p>Asisten konten TikTok untuk seller, affiliator, bisnis jasa, dan UMKM Indonesia.</p></div>
        <div className="lp-footer-links">
          <div><b>Produk</b><a href="#cara-kerja">Cara kerja</a><a href="#fitur">Fitur</a><a href="#harga">Paket &amp; harga</a></div>
          <div><b>Ruang kerja</b><Link href="/register">Daftar</Link><Link href="/dashboard/affiliate">Program affiliate</Link><Link href="/login">Masuk</Link></div>
          <div><b>Transparansi</b><Link href="/legal/privacy">Kebijakan privasi</Link><Link href="/legal/terms">Syarat &amp; ketentuan</Link><Link href="/legal/flow">Persetujuan Flow</Link></div>
        </div>
      </div>
      <div className="lp-footer-bottom"><span>© 2026 ASIKO · asistenkonten.my.id</span><span><Store size={14} style={{ verticalAlign: '-2px' }}/> Dibuat untuk usaha Indonesia</span></div>
    </footer>
  </div>;
}
