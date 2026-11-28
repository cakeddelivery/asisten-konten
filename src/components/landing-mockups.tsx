import { BadgePercent, CalendarDays, Clapperboard, FileText, House, Images, LayoutGrid, Moon, Network, Package, Play, Plus, Settings, Wallet } from 'lucide-react';
import { LogoMark, Monogram } from './brand';

// Decorative device mockups for the landing page. They are drawn from the same styles and menu as the real
// dashboard, filled with example products. Photos come from Unsplash (free licence); a brand cover shows
// underneath while a photo loads or if it cannot load.
export type Clip = { photo: string; title: string; product: string; status: string; tone: 'ok' | 'warn' | 'bad' | 'accent' | 'plain'; rendering?: boolean; play?: boolean };
export const photo = (id: string, width = 360) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${width}&h=${Math.round(width * 16 / 9)}&q=70`;
export const clips: Clip[] = [
  { photo: '1541643600914-78b084683601', title: 'Wangi tahan seharian, cuma 30 ml', product: 'Parfum Senja', status: 'Tayang 19.00', tone: 'accent' },
  { photo: '1544787219-7f47ccb76574', title: 'Matcha dingin buat jam 3 sore', product: 'Matcha Latte', status: 'Merender di PC', tone: 'warn', rendering: true },
  { photo: '1447933601403-0c6688de566e', title: 'Biji kopi pilihan, seduh di rumah', product: 'Kopi Gayo 250 g', status: 'Video siap', tone: 'ok', play: true },
  { photo: '1523275335684-37898b6baf30', title: 'Jam minimalis buat kerja dan nongkrong', product: 'Jam Tangan Basic', status: 'Terjadwal', tone: 'accent' },
  { photo: '1505740420928-5e560c06d30e', title: 'Bass mantap, harga masuk akal', product: 'Headphone Bass+', status: 'Video siap', tone: 'ok', play: true },
  { photo: '1542291026-7eec264c27ff', title: 'Sneakers merah bikin outfit hidup', product: 'Sneakers Merah', status: 'Dalam antrean', tone: 'plain' },
  { photo: '1556228578-8c89e6adf883', title: 'Rutinitas glowing 3 langkah', product: 'Paket Skincare', status: 'Terjadwal', tone: 'accent' },
  { photo: '1501339847302-ac426a4a7cbb', title: 'Kedai kopi baru di ujung jalan', product: 'Kedai Kopi Kita', status: 'Video siap', tone: 'ok', play: true },
];
const covers = ['linear-gradient(160deg,#FF7A2E,#D94600)', 'linear-gradient(160deg,#2A2D34,#181A1F)', 'linear-gradient(160deg,#5A4A3F,#241B16)', 'linear-gradient(160deg,#D94600,#5C1E00)'];

export function MockThumb({ clip, index = 0, hook = true, status = true }: { clip: Clip; index?: number; hook?: boolean; status?: boolean }) {
  return <span className="thumb">
    <span className="thumb-fallback" style={{ ['--g' as string]: covers[index % covers.length] }}><Monogram mono="#fff"/></span>
    {/* A background image, so a photo that cannot load leaves the brand cover instead of a broken-image icon. */}
    <span className="thumb-photo" style={{ backgroundImage: `url(${photo(clip.photo)})` }}/>
    {status && <span className="thumb-status" data-tone={clip.tone}><i/>{clip.status}</span>}
    {hook && <span className="thumb-hook">{clip.title}</span>}
    {clip.play && <span className="thumb-play"><Play size={14} fill="currentColor"/></span>}
    {clip.rendering && <span className="thumb-progress"/>}
  </span>;
}

const side: [string, typeof House, string?][] = [
  ['Beranda', House], ['Buat briefing', Plus, 'cta'], ['Produksi', Clapperboard, 'on'], ['Draft & caption', FileText], ['Jadwal', CalendarDays], ['Produk', Package],
  ['Affiliate', BadgePercent], ['Paket & tagihan', Wallet], ['Pustaka visual', Images], ['Virtual office', Network], ['Akun & koneksi', Settings],
];

export function BrowserMock() {
  return <div className="mock-browser" aria-hidden="true">
    <div className="mock-bar"><i/><i/><i/><span className="mock-url">asistenkonten.my.id/dashboard/review</span></div>
    <div className="mock-app">
      <div className="mock-side"><LogoMark/>{side.map(([label, Icon, flag]) => <span key={label} data-on={flag === 'on' || undefined} data-cta={flag === 'cta' || undefined}><Icon/>{label}</span>)}</div>
      <div className="mock-main">
        <div className="mock-head"><h4>Produksi<small>Pantau antrean render dan putar hasil video.</small></h4><span className="pill pill-ok">PC siap</span></div>
        <div className="mock-stats"><div><b>24</b>Video dibuat</div><div><b>6</b>Terjadwal minggu ini</div><div><b>3</b>Akun Flow berkredit</div></div>
        <div className="mock-thumbs">{clips.slice(0, 5).map((clip, index) => <MockThumb key={clip.title} clip={clip} index={index}/>)}</div>
        <div className="mock-thumbs">{clips.slice(3, 8).map((clip, index) => <MockThumb key={clip.title} clip={clip} index={index + 3} hook={false}/>)}</div>
      </div>
    </div>
  </div>;
}

const tabs: [string, typeof House][] = [['Beranda', House], ['Produksi', Clapperboard], ['Buat', Plus], ['Jadwal', CalendarDays], ['Lainnya', LayoutGrid]];

export function PhoneMock({ screen = 'production', theme, toast, className }: { screen?: 'home' | 'production' | 'schedule'; theme?: 'dark' | 'light'; toast?: boolean; className?: string }) {
  const active = screen === 'home' ? 'Beranda' : screen === 'schedule' ? 'Jadwal' : 'Produksi';
  return <div className={'mock-phone ' + (theme ? `is-${theme}-mock ` : '') + (className ?? '')} aria-hidden="true">
    <div className="mock-screen">
      <span className="mock-notch"/>
      {toast && <div className="mock-toast"><i><Monogram size={14} mono="#181A1F"/></i><div>Video sudah tayang<small>Kopi Gayo 250 g · 19.00 WIB</small></div></div>}
      <div className="mock-phead"><LogoMark/><i><Moon/></i></div>
      {screen === 'production' && <>
        <div className="mock-ptitle">Produksi</div>
        <div className="mock-ptabs"><span>Semua</span><span>Merender</span><span>Siap</span></div>
        <div className="mock-pgrid">{clips.slice(1, 7).map((clip, index) => <MockThumb key={clip.title} clip={clip} index={index}/>)}</div>
      </>}
      {screen === 'home' && <div style={{ padding: '0 14px', display: 'grid', gap: 10, overflow: 'hidden', flex: 1, alignContent: 'start' }}>
        <div style={{ background: '#0F1014', color: '#fff', borderRadius: 14, padding: 12 }}>
          <div style={{ font: '700 8px/1 var(--font-brand)', letterSpacing: '.14em', color: '#FF7A33' }}>BERIKUTNYA TAYANG</div>
          <div style={{ font: '800 13px/1.25 var(--font-brand)', marginTop: 6 }}>Parfum Senja 30 ml</div>
          <div style={{ fontSize: 9, color: '#C9CAD0', marginTop: 4 }}>Hari ini 19.00 WIB · 15 detik</div>
          <div style={{ marginTop: 8, display: 'inline-block', padding: '5px 9px', borderRadius: 8, background: '#FF5A00', color: '#181A1F', fontSize: 9, fontWeight: 700 }}>+ Buat briefing</div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 6 }}>{[['24', 'Video'], ['6', 'Terjadwal'], ['12', 'Produk']].map(([v, l]) => <div key={l} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 7, fontSize: 8, color: 'var(--muted)' }}><b style={{ display: 'block', font: '800 13px/1.2 var(--font-brand)', color: 'var(--text)' }}>{v}</b>{l}</div>)}</div>
        <div style={{ font: '800 10.5px/1 var(--font-brand)' }}>Akan tayang</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 6 }}>{clips.slice(0, 3).map((clip, index) => <MockThumb key={clip.title} clip={clip} index={index} hook={false} status={false}/>)}</div>
      </div>}
      {screen === 'schedule' && <div style={{ padding: '0 14px', display: 'grid', gap: 0, overflow: 'hidden', flex: 1, alignContent: 'start' }}>
        <div className="mock-ptitle" style={{ padding: '0 0 8px' }}>Jadwal</div>
        {clips.slice(2, 8).map((clip, index) => <div key={clip.title} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 0', borderBottom: '1px solid var(--line)' }}>
          <span style={{ width: 30, flex: 'none' }}><MockThumb clip={clip} index={index} hook={false} status={false}/></span>
          <span style={{ flex: 1, minWidth: 0 }}><b style={{ display: 'block', fontSize: 9.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{clip.product}</b><small style={{ fontSize: 8, color: 'var(--muted)' }}>15 detik · 720p · privat</small></span>
          <span style={{ textAlign: 'right', whiteSpace: 'nowrap' }}><b style={{ display: 'block', font: '800 11px/1 var(--font-brand)' }}>{['19.00', '12.00', '19.00', '20.30', '19.00', '12.00'][index]}</b><small style={{ fontSize: 7.5, color: 'var(--muted)' }}>{['Sen', 'Sel', 'Sel', 'Rab', 'Kam', 'Jum'][index]}</small></span>
        </div>)}
      </div>}
      <div className="mock-pnav">{tabs.map(([label, Icon]) => <span key={label} data-on={label === active || undefined} data-fab={label === 'Buat' || undefined}>{label === 'Buat' ? <i><Icon/></i> : <Icon/>}{label}</span>)}</div>
    </div>
  </div>;
}
