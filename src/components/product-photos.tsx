'use client';
import { useEffect, useState, type ChangeEvent } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { shrinkImage, uploadMedia } from '@/lib/media-client';

type Photo = { id: string; name: string };

// The photos of one product (up to 15), kept on the server. The first one is the cover of the product's videos.
export function ProductPhotos({ productId, productName }: { productId: string; productName: string }) {
  const [photos, setPhotos] = useState<Photo[]>();
  const [max, setMax] = useState(15);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setPhotos(undefined);
    fetch('/api/media?product=' + encodeURIComponent(productId), { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined)
      .then(data => { if (data) { setPhotos(data.photos); setMax(data.max); } }).catch(() => setPhotos([]));
  }, [productId]);
  async function add(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])].filter(file => /^image\/(jpeg|png|webp)$/.test(file.type));
    event.target.value = '';
    const room = max - (photos?.length ?? 0);
    if (!files.length) return;
    if (files.length > room) setError(`Maksimal ${max} foto per produk. ${room > 0 ? `Hanya ${room} foto pertama yang disimpan.` : ''}`); else setError('');
    for (const [index, file] of files.slice(0, Math.max(0, room)).entries()) {
      setBusy(`Mengunggah ${index + 1} dari ${Math.min(files.length, room)}…`);
      try { const data = await uploadMedia({ kind: 'product', product: productId, name: file.name, image: await shrinkImage(file) }); setPhotos(data.photos); dispatchEvent(new Event('asiko:photos')); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Foto belum tersimpan.'); break; }
    }
    setBusy('');
  }
  async function remove(photo: Photo) {
    if (!window.confirm('Hapus foto ini?')) return;
    const response = await fetch('/api/media?id=' + encodeURIComponent(photo.id), { method: 'DELETE' });
    if (response.ok) setPhotos(list => list?.filter(item => item.id !== photo.id));
  }
  const count = photos?.length ?? 0;
  return <div className="full product-photos">
    <div className="section-title-row"><div><h3>Foto produk · {count}/{max}</h3><p className="compact-help">Foto pertama menjadi sampul video {productName}. Tersimpan di server Asiko, jadi bisa dibuka dari perangkat mana pun.</p></div>
      <label className={'btn btn-outline btn-small' + (count >= max || busy ? ' is-disabled' : '')}><ImagePlus size={15}/> Tambah foto
        <input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden disabled={count >= max || !!busy} onChange={add}/></label></div>
    {busy && <p className="compact-help" role="status">{busy}</p>}
    {error && <p className="work-notice" role="alert">{error}</p>}
    {photos === undefined ? <p className="compact-help">Memuat foto…</p> : !count ? <p className="compact-help">Belum ada foto. Tambahkan foto produk dari berbagai sisi.</p>
      : <ul className="photo-grid">{photos.map((photo, index) => <li key={photo.id}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={'/api/media/' + photo.id} alt={photo.name || 'Foto produk'} loading="lazy"/>
        {index === 0 && <span className="pill pill-accent">Sampul</span>}
        <button type="button" aria-label="Hapus foto" onClick={() => remove(photo)}><Trash2 size={14}/></button>
      </li>)}</ul>}
  </div>;
}
