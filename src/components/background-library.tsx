'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { Check, ImagePlus, Trash2 } from 'lucide-react';
import { shrinkImage, uploadMedia } from '@/lib/media-client';
import { describeSettingInBrowser, geminiErrorMessage } from '@/lib/gemini-browser';
import { MediaThumb } from './media-thumb';

type Background = { id: string; name: string; look: string; active: boolean; createdAt: number };
type Listing = { backgrounds: Background[]; max: number; gemini: boolean; browser: boolean };

// Background konten: reference places for the open business profile. The active background's photo is given to Flow
// as a reference image and its written look sets the "Location" of each scene, so every video of the profile is
// filmed in the same place.
export function BackgroundLibrary({ profileName, azkaMode = false }: { profileName: string; azkaMode?: boolean }) {
  const [data, setData] = useState<Listing>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState('');
  const load = () => fetch('/api/media?kind=background', { cache: 'no-store' }).then(r => r.ok ? r.json() : Promise.reject(Error('load')))
    .then(value => setData(value)).catch(() => setNotice('Daftar background belum bisa dimuat. Coba muat ulang halaman.'));
  useEffect(() => { void load(); }, []);
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget, values = new FormData(form);
    const file = values.get('photo');
    if (!(file instanceof File) || !file.size) return setNotice('Pilih foto background.');
    setBusy(true); setNotice('');
    try {
      const image = await shrinkImage(file);
      let look = String(values.get('look') ?? '').trim();
      // In browser mode Gemini reads the place here, since the server cannot reach it.
      if (look.length < 20 && data?.gemini && data.browser) look = await describeSettingInBrowser('image/jpeg', image.replace(/^data:[^,]*,/, '')).catch(error => { throw Error(geminiErrorMessage(error)); });
      const result = await uploadMedia({ kind: 'background', name: String(values.get('name') ?? ''), look, image });
      setData(current => current ? { ...current, backgrounds: result.backgrounds } : current);
      form.reset(); setPreview('');
      setNotice('Background tersimpan.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Background belum tersimpan.'); }
    finally { setBusy(false); }
  }
  async function change(id: string, body: Record<string, unknown>, done: string) {
    const response = await fetch('/api/media', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, ...body }) });
    const value = await response.json().catch(() => ({}));
    if (response.ok) { setData(current => current ? { ...current, backgrounds: value.backgrounds } : current); setNotice(done); } else setNotice('Perubahan belum tersimpan.');
  }
  async function remove(item: Background) {
    if (!window.confirm('Hapus background ini?')) return;
    const response = await fetch('/api/media?id=' + encodeURIComponent(item.id), { method: 'DELETE' });
    if (response.ok) void load();
  }
  return <>
    {notice && <p className="work-notice" role="status">{notice}</p>}
    <section className="work-card">
      <div className="section-title-row"><div><h2>Background · {profileName}</h2>
        <p className="compact-help">Tempat yang menjadi latar video profil ini. {azkaMode ? 'Foto background aktif dipakai azka sebagai contoh tempat (bersama foto produk), dan gambarannya ikut ditulis di setiap adegan, jadi tempatnya sama walau produknya berganti.' : 'Foto background aktif dikirim ke Google Flow sebagai gambar contoh tempat (bersama foto produk), dan gambarannya ikut ditulis di setiap adegan, jadi tempatnya sama walau produknya berganti.'} Tanpa background aktif, Asiko memakai latar bawaan sesuai persona.</p></div>
        {data && <span className="pill pill-plain">{data.backgrounds.length}/{data.max}</span>}</div>
      {!data ? <p className="compact-help" role="status">Memuat…</p> : !data.backgrounds.length ? <p className="compact-help">Belum ada background. Unggah foto tempat usaha, studio, atau suasana yang Anda inginkan.</p>
        : <ul className="bg-grid">{data.backgrounds.map(item => <li key={item.id} data-active={item.active}>
          <MediaThumb id={item.id} alt={item.name || 'Background'}/>
          <div className="char-body">
            <strong>{item.name || 'Tanpa nama'} {item.active && <span className="pill pill-ok"><Check size={12}/> Dipakai</span>}</strong>
            <details><summary>Gambaran tempat untuk video</summary>
              <form onSubmit={event => { event.preventDefault(); void change(item.id, { look: String(new FormData(event.currentTarget).get('look') ?? '') }, 'Gambaran tersimpan.'); }}>
                <textarea name="look" defaultValue={item.look} rows={3} maxLength={500} aria-label="Gambaran tempat"/>
                <button className="btn btn-outline btn-small" type="submit">Simpan gambaran</button>
              </form></details>
            {item.look.length < 20 && <small>Tulis gambaran tempat agar background ini bisa dipakai di video.</small>}
            <div className="btn-row">
              {!item.active ? <button type="button" className="btn btn-primary btn-small" disabled={item.look.length < 20} onClick={() => change(item.id, { active: true }, 'Background dipakai di video berikutnya.')}>Pakai</button>
                : <button type="button" className="btn btn-outline btn-small" onClick={() => change(item.id, { active: false }, 'Video kembali memakai latar bawaan.')}>Berhenti pakai</button>}
              <button type="button" className="btn btn-ghost btn-small" aria-label="Hapus background" onClick={() => remove(item)}><Trash2 size={15}/></button>
            </div>
          </div>
        </li>)}</ul>}
    </section>
    <section className="work-card">
      <h2>Tambah background</h2>
      <form className="form-grid align-start" onSubmit={add}>
        <label className="full char-upload">{preview ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={preview} alt="Pratinjau background"/> : <span><ImagePlus size={28}/> Pilih foto tempat, tanpa orang di dalamnya</span>}
          <input name="photo" type="file" accept="image/png,image/jpeg,image/webp" required onChange={event => { const file = event.currentTarget.files?.[0]; setPreview(file ? URL.createObjectURL(file) : ''); }}/></label>
        <label>Nama<input name="name" maxLength={80} placeholder="Contoh: Etalase toko"/></label>
        <label>Gambaran tempat {data?.gemini ? <span className="compact-help">(opsional, Gemini membacanya dari foto)</span> : null}
          <textarea name="look" rows={3} maxLength={500} required={!data?.gemini} minLength={data?.gemini ? undefined : 20} placeholder="Contoh: kedai kopi kecil, dinding bata, lampu kuning hangat, meja kayu"/></label>
        <div className="full"><button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan background'}</button></div>
      </form>
    </section>
  </>;
}
