'use client';
import { useState } from 'react';
import { Check, Link2 } from 'lucide-react';
import { rupiah } from '@/lib/food';

export type LinkFound = { grab: string; name: string; description: string; price?: number; shopId: string; url: string; photos: number; source: 'connector' | 'server'; connector?: string };

const messages: Record<string, string> = {
  not_shop_link: 'Tempel link produk dari TikTok Shop atau Tokopedia (misalnya https://vt.tokopedia.com/t/… dari tombol Bagikan).',
  no_connector: 'Connector (Chrome di VPS/PC) sedang tidak tersambung, dan halaman produk tidak bisa dibuka dari server Asiko. Nyalakan connector, lalu coba lagi.',
  captcha: 'Halaman produk meminta verifikasi (captcha) di Chrome connector. Buka Layar connector, selesaikan verifikasinya, lalu coba lagi.',
  not_product: 'Halaman ini tidak terbaca sebagai halaman produk. Pastikan link-nya membuka satu produk (bukan halaman toko atau etalase).',
  not_read: 'Halaman produk belum bisa dibaca. Coba lagi sebentar lagi, atau isi produk secara manual di bawah.',
  expired: 'Hasil pembacaan sudah kedaluwarsa. Tempel link-nya lagi.',
};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// "Isi otomatis dari link": the owner pastes a product link; Asiko reads the product page (in the connector's Chrome)
// and fills in the form below. Nothing is saved until the owner presses "Simpan produk".
export function ProductLink({ onFound }: { onFound: (found: LinkFound) => void }) {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function read() {
    setError(''); setBusy('Membuka halaman produk…');
    try {
      const start = await fetch('/api/catalog/grab', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) });
      const started = await start.json().catch(() => ({})) as { grab?: string; code?: string };
      if (!start.ok || !started.grab) throw Error(messages[started.code ?? ''] ?? messages.not_read);
      const until = Date.now() + 180_000;
      for (let round = 0; Date.now() < until; round++) {
        await sleep(2000);
        if (round === 5) setBusy('Membaca nama, deskripsi, dan foto produk… (bisa sampai 1 menit)');
        const answer = await fetch('/api/catalog/grab?grab=' + encodeURIComponent(started.grab), { cache: 'no-store' }).then(r => r.json()).catch(() => undefined) as (LinkFound & { state?: string; code?: string }) | undefined;
        if (!answer || answer.state === 'reading') continue;
        if (answer.state === 'failed' || answer.code) throw Error(messages[answer.code ?? ''] ?? messages.not_read);
        onFound({ ...answer, grab: started.grab });
        setLink('');
        return;
      }
      throw Error(messages.not_read);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : messages.not_read);
    } finally { setBusy(''); }
  }
  return <div className="full product-link">
    <label>Isi otomatis dari link produk (TikTok Shop / Tokopedia)
      <span className="product-link-row">
        <input value={link} onChange={event => setLink(event.target.value)} maxLength={600} placeholder="Tempel link produk, misalnya https://vt.tokopedia.com/t/…" disabled={!!busy}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (link.trim() && !busy) void read(); } }}/>
        <button type="button" className="btn btn-outline" disabled={!link.trim() || !!busy} onClick={() => void read()}><Link2 size={15}/> {busy ? 'Membaca…' : 'Ambil info'}</button>
      </span>
    </label>
    <span className="compact-help">Asiko membuka link itu di Chrome connector, lalu mengisi nama, deskripsi dari penjual, ID produk, dan fotonya. Periksa dulu hasilnya sebelum disimpan.</span>
    {busy && <p className="compact-help" role="status">{busy}</p>}
    {error && <p className="work-notice" role="alert">{error}</p>}
  </div>;
}

// The photos found on the page: all chosen at first; a tap leaves one out.
export function LinkPhotos({ found, chosen, setChosen }: { found: LinkFound; chosen: number[]; setChosen: (next: number[]) => void }) {
  if (!found.photos) return <p className="full compact-help">Foto produk tidak ikut terbaca dari halaman. Setelah disimpan, tambahkan fotonya di bawah.</p>;
  return <div className="full product-photos">
    <div><h3>Foto dari link · {chosen.length}/{found.photos} dipilih</h3>
      <p className="compact-help">Ketuk foto untuk tidak memakainya (misalnya foto yang bukan produk ini). Foto yang dipilih ikut tersimpan saat “Simpan produk”; foto pertama menjadi sampul.</p></div>
    <ul className="photo-grid">{Array.from({ length: found.photos }, (_, index) => {
      const on = chosen.includes(index);
      return <li key={index} className={on ? 'is-chosen' : 'is-left-out'}>
        <button type="button" className="photo-pick" aria-pressed={on} aria-label={on ? 'Jangan pakai foto ini' : 'Pakai foto ini'}
          onClick={() => setChosen(on ? chosen.filter(n => n !== index) : [...chosen, index].sort((a, b) => a - b))}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/catalog/grab?grab=${encodeURIComponent(found.grab)}&photo=${index}`} alt={`Foto ${index + 1} dari link`} loading="lazy"/>
          {on && <span className="photo-check"><Check size={14}/></span>}
        </button>
      </li>;
    })}</ul>
  </div>;
}

export function linkSummary(found: LinkFound) {
  const parts = [`Terbaca dari link: “${found.name}”.`];
  parts.push(found.description ? 'Deskripsi diambil dari tulisan penjual; rapikan bila perlu.' : 'Deskripsi tidak terbaca dari halaman: tulis sendiri di kolom Deskripsi produk.');
  parts.push(found.shopId ? `ID produk ${found.shopId}.` : 'ID produk tidak terbaca (saat posting produk dicari dengan namanya).');
  if (found.price) parts.push(`Harga di halaman: ${rupiah(found.price)} (hanya info, video tidak pernah menyebut harga).`);
  if (found.source === 'server') parts.push('Dibaca oleh server Asiko karena connector tidak bisa membukanya, jadi hasilnya bisa kurang lengkap.');
  return parts.join(' ');
}
