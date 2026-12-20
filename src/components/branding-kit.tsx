'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ArrowUpRight, Download, PackagePlus, Sparkles } from 'lucide-react';
import { aiTeam } from '@/lib/ai-team';
import { shrinkImage, uploadMedia } from '@/lib/media-client';
import { AgentAvatar, refreshAgentPhotos, useAgentPhotos } from './agent-avatar';
import { useGemini } from './gemini-settings';
import { geminiErrorMessage, teamPortraitInBrowser } from '@/lib/gemini-browser';
import { plans, rupiah } from '@/lib/plans';
import type { Product } from '@/lib/catalog';

// Branding Asiko (super admin): ready product entries that describe Asiko itself, with mockup images taken from
// Asiko's real screens, so Asiko's own TikTok account can be run with Asiko. Facts come from the plans and the
// production rules in the code, so the videos never promise what Asiko does not do.
const free = plans[0], pro = plans.find(plan => plan.id === 'PRO')!, business = plans.find(plan => plan.id === 'BUSINESS')!;
const site = 'https://asistenkonten.my.id';
export const brandingItems = [
  { id: '5f1c2a40-7d3e-4b8a-9c11-2a6e0b9d4f01', name: 'Asiko — asisten konten TikTok', image: 'asiko-phone-beranda.png',
    knowledge: `Asiko mengubah satu brief menjadi video TikTok 10 sampai 30 detik. Pengguna cukup menulis topik, manfaat utama, dan untuk siapa. Asiko menulis caption, membagi video menjadi paling banyak 4 klip, merender lewat Google Flow di PC pengguna dengan Asiko Connector, menyambung dan mengedit klip, lalu memposting ke TikTok sesuai jadwal. Cocok untuk seller, affiliator, bisnis jasa, dan UMKM. Daftar gratis di asistenkonten.my.id dengan akun Google.` },
  { id: '5f1c2a40-7d3e-4b8a-9c11-2a6e0b9d4f02', name: 'Paket Free Asiko', image: 'asiko-price-free.png',
    knowledge: `Paket Free Asiko gratis (${rupiah(free.price)} per bulan): ${free.features.join(', ')}, penyimpanan ${free.storage}. Cukup daftar dengan akun Google, isi nama, WhatsApp, username, dan kata sandi. Tanpa kartu kredit.` },
  { id: '5f1c2a40-7d3e-4b8a-9c11-2a6e0b9d4f03', name: 'Paket Pro Asiko', image: 'asiko-price-pro.png',
    knowledge: `Paket Pro Asiko ${rupiah(pro.price)} per bulan: ${pro.features.join(', ')}, penyimpanan ${pro.storage}, analitik ${pro.analytics}. Termasuk Karakter tetap: wajah yang sama di setiap video dari karakter Google Flow dengan foto referensi. Paket Business ${rupiah(business.price)} per bulan untuk ${business.profiles} akun TikTok.` },
  { id: '5f1c2a40-7d3e-4b8a-9c11-2a6e0b9d4f04', name: 'Jadwal posting otomatis Asiko', image: 'asiko-phone-jadwal.png',
    knowledge: 'Di Asiko, pengguna mengatur berapa video per hari dan jam rekomendasinya. Asiko mengisi slot berikutnya sendiri, merender video sebelum jadwal, lalu memposting ke TikTok. Semua jadwal terlihat di menu Jadwal lengkap dengan thumbnail video, dan bisa dipantau dari HP.' },
  { id: '5f1c2a40-7d3e-4b8a-9c11-2a6e0b9d4f05', name: 'Kredit Flow transparan di Asiko', image: 'asiko-kredit.png',
    knowledge: 'Asiko menampilkan perkiraan kredit Google Flow sebelum video dirender. Default render 360p hemat kredit: video 10 detik brief terkunci 5 scene terpisah estimasi 20 kredit di 360p (60 kredit di 720p). Kredit memakai akun Google Flow milik pengguna sendiri; tagihan akhir mengikuti penawaran Flow saat render.' },
  { id: '5f1c2a40-7d3e-4b8a-9c11-2a6e0b9d4f06', name: 'Dashboard Asiko di HP', image: 'asiko-phone-produksi.png',
    knowledge: 'Dashboard Asiko nyaman dipakai di HP, dengan mode terang dan mode malam. Menu utama ada di bawah jempol: Beranda, Produksi, tombol Buat, Jadwal, dan Lainnya. Pengguna bisa melihat video yang sedang dirender, memutar hasil, dan mengecek jadwal tayang dari mana saja.' },
] as const;
const images = [...new Set([...brandingItems.map(item => item.image), 'asiko-phone-beranda.png', 'asiko-icon.png'])];

// Each branding product gets its mockup as its first product photo, on the server.
async function storeReferences(items: { productId: string; image: string }[]) {
  for (const item of items) {
    const existing = await fetch('/api/media?product=' + item.productId, { cache: 'no-store' }).then(r => r.json()).catch(() => ({ photos: [] }));
    if (existing.photos?.length) continue;
    const response = await fetch('/branding/' + item.image);
    if (!response.ok) throw Error('image');
    await uploadMedia({ kind: 'product', product: item.productId, name: item.image, image: await shrinkImage(await response.blob()) });
  }
  dispatchEvent(new Event('asiko:photos'));
}

export function BrandingKit({ persona, products, save }: { persona: string; products: Product[]; save: (items: Product[]) => Promise<boolean> }) {
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // Asiko is a service with a website, not a TikTok Shop item, so the entries need the "Bisnis jasa" persona.
  const fits = persona === 'SERVICE';
  const added = brandingItems.filter(item => products.some(product => product.id === item.id)).length;
  async function addAll() {
    setBusy(true); setNotice('');
    try {
      const entries: Product[] = brandingItems.map(item => ({ id: item.id, persona: 'SERVICE', category: '', name: item.name, knowledge: item.knowledge, target: site, shopId: '', weight: 1 }));
      if (!await save(entries)) return;
      await storeReferences(brandingItems.map(item => ({ productId: item.id, image: item.image })));
      setNotice('Produk branding dan foto mockup-nya sudah masuk ke Produk. Buat briefing dengan memilih salah satunya.');
    } catch { setNotice('Produk tersimpan, tapi foto mockup belum bisa diunggah. Unduh gambarnya di bawah dan tambahkan dari menu Produk.'); }
    finally { setBusy(false); }
  }
  return <>
    {notice && <p className="work-notice" role="status">{notice}</p>}
    <TeamPortraits/>
    <section className="work-card">
      <div className="section-title-row"><div><h2>Produk branding Asiko</h2><p className="compact-help">{brandingItems.length} produk siap pakai untuk akun TikTok Asiko. Isinya mengikuti paket dan aturan produksi yang berlaku.</p></div>
        <button type="button" className="btn btn-primary" onClick={addAll} disabled={busy || !fits}><PackagePlus size={17}/> {added ? 'Perbarui di Produk' : 'Tambahkan ke Produk'}</button></div>
      {!fits && <p className="work-notice">Asiko adalah layanan dengan website, bukan produk TikTok Shop, jadi produk ini memakai persona <b>Bisnis jasa</b> dengan ajakan ke website. Ubah persona di <Link className="text-link" href="/dashboard/settings#profil">Akun &amp; koneksi → Profil</Link> saat memproduksi konten Asiko.</p>}
      <div className="brand-grid">{brandingItems.map(item => <article className="brand-item" key={item.id}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={'/branding/' + item.image} alt={'Mockup ' + item.name} loading="lazy"/>
        <div><h3>{item.name}</h3><p>{item.knowledge}</p>{products.some(product => product.id === item.id) && <span className="pill pill-ok">Sudah di Produk</span>}</div>
      </article>)}</div>
    </section>
    <section className="work-card">
      <h2>Gambar mockup</h2>
      <p className="compact-help">Diambil dari tampilan Asiko yang asli. Pakai sebagai foto referensi produk atau materi posting.</p>
      <div className="brand-files">{images.map(name => <a key={name} href={'/branding/' + name} download className="brand-file">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={'/branding/' + name} alt="" loading="lazy"/><span><Download size={14}/> {name}</span></a>)}</div>
    </section>
  </>;
}

// Portraits of the AI team, made with the super admin's Gemini key: realistic Indonesian faces, shown to everyone.
function TeamPortraits() {
  const { gemini } = useGemini();
  const times = useAgentPhotos();
  const [working, setWorking] = useState<string>();
  const [message, setMessage] = useState('');
  async function make(names: string[]) {
    setMessage(''); const failures: string[] = [];
    for (const name of names) {
      setWorking(name);
      try {
        const post = (body: object) => fetch('/api/agents/photos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        let response = await post({ name });
        let data = await response.json().catch(() => ({}));
        if (data.code === 'browser' || data.code === 'location') {
          // Google refuses the Asiko server's region: Gemini draws the portrait from this browser.
          const member = aiTeam.find(item => item.name === name)!;
          const picture = await teamPortraitInBrowser(member.look).catch(error => { setMessage(geminiErrorMessage(error)); return undefined; });
          if (!picture) { failures.push(name); continue; }
          response = await post({ name, image: picture.base64 });
          data = await response.json().catch(() => ({}));
        }
        if (!response.ok) { failures.push(name); setMessage(data.message ?? `Foto ${name} belum berhasil dibuat.`); continue; }
        await refreshAgentPhotos();
      } catch { failures.push(name); }
    }
    setWorking(undefined);
    if (failures.length) setMessage(`Foto ${failures.join(', ')} belum berhasil dibuat. Coba lagi, atau unggah foto sendiri di bawah nama masing-masing.`);
    else if (names.length) setMessage('Foto tim tersimpan.');
  }
  async function upload(name: string, file: File) {
    setWorking(name); setMessage('');
    try {
      const image = await shrinkImage(file);
      const response = await fetch('/api/agents/photos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, image: image.replace(/^data:[^,]*,/, '') }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(data.message ?? 'upload');
      await refreshAgentPhotos(); setMessage(`Foto ${name} tersimpan.`);
    } catch (error) { setMessage(error instanceof Error && error.message !== 'upload' ? error.message : `Foto ${name} belum tersimpan.`); }
    finally { setWorking(undefined); }
  }
  const missing = aiTeam.filter(member => !times[member.name]).map(member => member.name);
  return <section className="work-card">
    <div className="section-title-row"><div><h2>Foto Tim AI</h2><p className="compact-help">Wajah Indonesia yang realistis untuk keenam agent, dibuat dengan Gemini. Tampil untuk semua pengguna.</p></div>
      <button type="button" className="btn btn-primary" disabled={!!working || !gemini?.connected || !gemini.imageModel}
        title={!gemini ? 'Status Gemini belum terbaca' : !gemini.connected ? 'Sambungkan Gemini dulu' : !gemini.imageModel ? 'Model gambar tidak tersedia untuk key ini' : undefined}
        onClick={() => make(missing.length ? missing : aiTeam.map(member => member.name))}>
        <Sparkles size={16}/> {working ? `Membuat foto ${working}…` : missing.length ? `Buat ${missing.length} foto` : 'Buat ulang semua'}</button></div>
    {!gemini && <p className="work-notice">Status Gemini belum terbaca. Unggah foto sendiri tetap bisa di bawah nama masing-masing.</p>}
    {gemini && !gemini.connected && <p className="work-notice">{gemini.loadError ? 'Status Gemini belum terbaca (jaringan/server), bukan berarti belum tersambung.' : 'Foto tim belum dibuat. Sambungkan Gemini untuk membuatnya otomatis, atau unggah foto sendiri di bawah nama masing-masing.'} <Link className="text-link" href="/dashboard/settings#gemini">Akun &amp; koneksi → AI Gemini <ArrowUpRight size={14}/></Link></p>}
    {gemini?.connected && !gemini.imageModel && <p className="work-notice">Gemini tersambung, tetapi model gambar tidak tersedia untuk key ini. Unggah foto sendiri di bawah nama masing-masing.</p>}
    {message && <p className="work-notice" role="alert">{message}</p>}
    <ul className="team-portraits">{aiTeam.map(member => <li key={member.name} data-busy={working === member.name}>
      <AgentAvatar name={member.name} className="team-portrait"/>
      <strong>{member.name}</strong><small>{member.role}</small>
      <button type="button" className="btn btn-ghost btn-small" disabled={!!working || !gemini?.connected || !gemini.imageModel} onClick={() => make([member.name])}>{times[member.name] ? 'Buat ulang' : 'Buat foto'}</button>
      <label className={'btn btn-ghost btn-small' + (working ? ' is-disabled' : '')}>Unggah foto
        <input type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={!!working}
          onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void upload(member.name, file); }}/></label>
      {!times[member.name] && <small>Foto belum dibuat — yang tampil inisial.</small>}
    </li>)}</ul>
  </section>;
}
