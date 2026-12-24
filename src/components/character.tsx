'use client';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ArrowUpRight, Check, ImagePlus, Lock, Mic, Sparkles, Trash2, UserRound, Wand2 } from 'lucide-react';
import { plans, rupiah } from '@/lib/plans';
import { describeInBrowser, geminiErrorMessage, portraitInBrowser } from '@/lib/gemini-browser';
import { failName } from './pc-status';

type Character = { id: string; name: string; gender: 'female' | 'male'; look: string; source: 'upload' | 'gemini' | 'flow'; prompt: string; active: boolean; createdAt: number };
type FlowJob = { id: string; name: string; state: 'queued' | 'claimed' | 'done' | 'failed'; error: string | null; createdAt: number };
type Listing = { unlocked: boolean; gemini: boolean; browser?: boolean; flow?: boolean; flowJobs?: FlowJob[]; characters: Character[] };

// A gallery photo, made smaller in the browser (longest side 1024 px, JPEG) before it is sent.
async function shrink(file: File) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.9);
}

const ideas = [
  'Perempuan 25 tahun berjilbab krem, wajah ramah, blus putih rapi',
  'Perempuan 28 tahun tanpa jilbab, rambut hitam sebahu, kemeja denim',
  'Laki-laki 30 tahun, rambut pendek rapi, kumis tipis, kemeja batik biru',
  'Ibu 40 tahun berjilbab cokelat, hangat dan keibuan, gamis polos',
];

// Karakter: who appears and speaks in the videos. The voice is for every plan. Pro and Business make fixed
// characters right here, from a gallery photo or with Gemini from a prompt, without opening Google Flow.
export function CharacterPage({ plan, voice, characterName, characterMode, characterLock, production, ops, save, profileName, azkaMode = false }: {
  plan: string; voice: string; characterName: string; characterMode?: 'faceless' | 'hands' | 'model'; characterLock?: string;
  production: boolean; ops: boolean; profileName?: string; azkaMode?: boolean;
  save: (value: { voice: 'female' | 'male'; characterName?: string; characterMode?: 'faceless' | 'hands' | 'model'; characterLock?: string }) => Promise<boolean>;
}) {
  const [notice, setNotice] = useState('');
  const [listing, setListing] = useState<Listing>();
  const [mode, setMode] = useState<'upload' | 'generate' | 'flow'>('generate');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState('');
  const pro = plans.find(item => item.id === 'PRO')!;
  const unlocked = listing ? listing.unlocked : plan === 'PRO' || plan === 'BUSINESS';
  useEffect(() => {
    fetch('/api/characters', { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined).then(data => { if (!data) { setNotice('Daftar karakter belum bisa dimuat. Muat ulang halaman.'); return; } setListing(data); if (data.flow && !azkaMode) setMode('flow'); }).catch(() => setNotice('Daftar karakter belum bisa dimuat. Muat ulang halaman.'));
  }, []);
  // While Google Flow is drawing on the PC, the list is checked every few seconds so the new character shows up.
  const drawing = (listing?.flowJobs ?? []).some(job => job.state === 'queued' || job.state === 'claimed');
  useEffect(() => {
    if (!drawing) return;
    const timer = setInterval(() => { fetch('/api/characters', { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined).then(data => data && setListing(data)).catch(() => undefined); }, 8000);
    return () => clearInterval(timer);
  }, [drawing]);
  const active = listing?.characters.find(item => item.active);

  async function submitVoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = form.get('voice') === 'male' ? 'male' : 'female';
    const mode = String(form.get('characterMode') ?? 'model');
    const lock = String(form.get('characterLock') ?? '').trim().slice(0, 300);
    if (await save({ voice: value, characterName,
      characterMode: mode === 'faceless' || mode === 'hands' ? mode : 'model',
      characterLock: lock || undefined })) setNotice('Suara & Character Studio tersimpan untuk profil ini.');
  }
  async function submitFlowName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('characterName') ?? '').trim().slice(0, 60);
    if (await save({ voice: voice === 'male' ? 'male' : 'female', characterName: name || undefined, characterMode, characterLock: characterLock || undefined })) setNotice(name ? `Nama karakter Flow "${name}" tersimpan.` : 'Nama karakter Flow dikosongkan.');
  }
  async function request(method: string, body?: unknown, query = '') {
    const response = await fetch('/api/characters' + query, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.message ?? 'Belum berhasil. Coba lagi.');
    if (data.characters) setListing(current => current ? { ...current, characters: data.characters } : current);
    return data;
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true); setNotice('');
    try {
      const base = { name: String(data.get('name') ?? ''), gender: data.get('gender') === 'male' ? 'male' : 'female' };
      if (mode === 'flow') {
        const result = await request('POST', { ...base, mode, prompt: String(data.get('prompt') ?? '') });
        setListing(current => current ? { ...current, flowJobs: result.flowJobs ?? current.flowJobs } : current);
      }
      else if (mode === 'generate') {
        const prompt = String(data.get('prompt') ?? '');
        const response = await fetch('/api/characters', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...base, mode, prompt }) });
        const result = await response.json().catch(() => ({}));
        if (result.code === 'browser' || result.code === 'location') {
          // Google refuses the Asiko server's region: Gemini draws the portrait from this browser.
          const picture = await portraitInBrowser(base.gender as 'female' | 'male', prompt).catch(error => { throw Error(geminiErrorMessage(error)); });
          await request('POST', { ...base, mode: 'generated', prompt, image: picture.base64, look: picture.look });
        } else if (!response.ok) throw Error(result.message ?? 'Belum berhasil. Coba lagi.');
        else if (result.characters) setListing(current => current ? { ...current, characters: result.characters } : current);
      }
      else {
        const file = data.get('photo');
        if (!(file instanceof File) || !file.size) throw Error('Pilih foto dari galeri.');
        const image = await shrink(file);
        let look = String(data.get('look') ?? '').trim();
        // In browser mode Gemini reads the photo here, since the server cannot reach it.
        if (look.length < 20 && listing?.gemini && listing.browser) look = await describeInBrowser('image/jpeg', image.replace(/^data:[^,]*,/, '')).catch(error => { throw Error(geminiErrorMessage(error)); });
        await request('POST', { ...base, mode, image, look, consent: data.get('consent') === 'on' });
      }
      form.reset(); setPreview('');
      setNotice(mode === 'flow' ? 'Permintaan dikirim ke Google Flow di PC. Karakter muncul di atas begitu gambarnya jadi (biasanya 1–3 menit).' : mode === 'generate' ? 'Karakter dibuat dengan Gemini dan tersimpan.' : 'Karakter dari foto tersimpan.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Belum berhasil. Coba lagi.'); }
    finally { setBusy(false); }
  }
  async function change(id: string, body: Record<string, unknown>, done: string) {
    try { await request('PATCH', { id, ...body }); setNotice(done); } catch (error) { setNotice(error instanceof Error ? error.message : 'Belum tersimpan.'); }
  }
  async function remove(item: Character) {
    if (!window.confirm(`Hapus karakter ${item.name}?`)) return;
    try { await request('DELETE', undefined, '?id=' + encodeURIComponent(item.id)); setNotice('Karakter dihapus.'); } catch (error) { setNotice(error instanceof Error ? error.message : 'Belum terhapus.'); }
  }

  return <>
    {notice && <p className="work-notice" role="status">{notice}</p>}
    <section className="work-card">
      <div className="section-title-row"><div><h2><Mic size={18} style={{ verticalAlign: '-3px' }}/> Suara video</h2><p className="compact-help">Semua paket. {active ? `Karakter aktif (${active.name}) menentukan suara: ${active.gender === 'male' ? 'laki-laki' : 'perempuan'}.` : 'Pemeran di video selalu sesuai suara ini.'}</p></div></div>
      <form className="form-grid" onSubmit={submitVoice}>
        <label>Pemeran & suara<select name="voice" defaultValue={voice === 'male' ? 'male' : 'female'} disabled={!!active}><option value="female">Perempuan</option><option value="male">Laki-laki</option></select></label>
        <label>Character Studio profil ini<select name="characterMode" defaultValue={characterMode ?? 'model'}>
          <option value="faceless">Tanpa Wajah — produk bintang utama</option>
          <option value="hands">Tangan Saja — tangan mencoba produk</option>
          <option value="model">Model In Frame — model berbicara</option></select></label>
        <label className="full">Character Lock (ciri sama di semua scene)<input name="characterLock" defaultValue={characterLock} maxLength={300} placeholder="Contoh: hijab pastel, senyum hangat, blus krem"/>
          <span className="compact-help">{characterLock ? 'Lock ini yang dipakai di semua scene.' : active?.look ? `Kosong = memakai ciri karakter aktif (${active.name}): ${active.look.slice(0, 300)}` : 'Kosong dan belum ada karakter aktif: isi ciri yang harus sama di semua scene.'}</span></label>
        <div className="full"><button className="btn btn-dark" type="submit">Simpan suara & karakter</button></div>
      </form>
    </section>
    {unlocked ? <>
      <section className="work-card">
        <div className="section-title-row"><div><h2><UserRound size={18} style={{ verticalAlign: '-3px' }}/> Karakter{profileName ? ' · ' + profileName : ' saya'}</h2>
          <p className="compact-help">Karakter untuk profil ini saja; setiap profil punya karakternya sendiri. {azkaMode ? 'Foto karakter aktif dipakai azka sebagai contoh wajah (bersama foto produk dan background), jadi orangnya sama di setiap adegan dan setiap video.' : 'Foto karakter aktif dikirim ke Google Flow sebagai gambar contoh wajah (bersama foto produk dan background), jadi orangnya sama di setiap adegan dan setiap video.'}{!production && ' Dipakai saat produksi otomatis aktif untuk akun Anda.'}</p></div>
          <span className="pill pill-ok">Aktif di paket Anda</span></div>
        {!listing ? <p className="compact-help" role="status">Memuat karakter…</p> : !listing.characters.length ? <p className="compact-help">Belum ada karakter. Buat yang pertama di bawah; karakter pertama otomatis dipakai.</p>
          : <ul className="char-grid">{listing.characters.map(item => <li key={item.id} className="char-card" data-active={item.active}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/characters/${item.id}/image`} alt={'Foto ' + item.name} loading="lazy"/>
            <div className="char-body">
              <strong>{item.name} {item.active && <span className="pill pill-ok"><Check size={12}/> Dipakai</span>}</strong>
              <small>{item.gender === 'male' ? 'Laki-laki' : 'Perempuan'} · {item.source === 'gemini' ? 'dibuat Gemini' : item.source === 'flow' ? 'dibuat Google Flow' : 'foto galeri'}</small>
              <details><summary>Ciri-ciri untuk video</summary>
                <form onSubmit={event => { event.preventDefault(); void change(item.id, { look: String(new FormData(event.currentTarget).get('look') ?? '') }, 'Ciri-ciri tersimpan.'); }}>
                  <textarea name="look" defaultValue={item.look} rows={4} maxLength={500} aria-label={'Ciri-ciri ' + item.name}/>
                  <button className="btn btn-outline btn-small" type="submit">Simpan ciri-ciri</button>
                </form></details>
              <div className="btn-row">
                {!item.active && <button type="button" className="btn btn-primary btn-small" onClick={() => change(item.id, { active: true }, `${item.name} dipakai di video berikutnya.`)}>Pakai karakter ini</button>}
                {item.active && <button type="button" className="btn btn-outline btn-small" onClick={() => change(item.id, { active: false }, 'Video kembali memakai pemeran bawaan.')}>Berhenti pakai</button>}
                <button type="button" className="btn btn-ghost btn-small" onClick={() => remove(item)} aria-label={'Hapus ' + item.name}><Trash2 size={15}/></button>
              </div>
            </div>
          </li>)}</ul>}
      </section>
      <section className="work-card" aria-labelledby="char-new">
        <h2 id="char-new">Tambah karakter</h2>
        <div className="seg" role="group" aria-label="Cara membuat karakter">
          {!azkaMode && listing?.flow && <button type="button" aria-pressed={mode === 'flow'} onClick={() => setMode('flow')}><Sparkles size={15}/> Buat lewat Google Flow</button>}
          <button type="button" aria-pressed={mode === 'generate'} onClick={() => setMode('generate')}><Wand2 size={15}/> Buat dengan Gemini</button>
          <button type="button" aria-pressed={mode === 'upload'} onClick={() => setMode('upload')}><ImagePlus size={15}/> Upload dari galeri</button>
        </div>
        {mode === 'generate' && listing && !listing.gemini ? <p className="work-notice">Membuat karakter dari prompt memakai Gemini dengan API key Anda sendiri. <Link className="text-link" href="/dashboard/settings#gemini">Sambungkan Gemini <ArrowUpRight size={14}/></Link></p>
          : <form className="form-grid" onSubmit={create} key={mode}>
            <label>Nama karakter<input name="name" required maxLength={40} placeholder="Contoh: Rani"/></label>
            <label>Jenis kelamin & suara<select name="gender" defaultValue="female"><option value="female">Perempuan</option><option value="male">Laki-laki</option></select></label>
            {mode === 'flow' && <p className="full compact-help">Digambar Google Flow (Nano Banana) di PC Anda lewat Asiko Connector, memakai akun Flow yang siap. Gambar di Flow <b>tidak memakai kredit</b>. PC dan connector harus menyala.</p>}
            {mode !== 'upload' ? <label className="full">Gambaran karakter<textarea name="prompt" required minLength={10} maxLength={600} rows={3} placeholder="Usia, jilbab atau rambut, pakaian, kesan wajah"/>
              <span className="char-ideas">{ideas.map(idea => <button type="button" key={idea} className="chip" onClick={event => { const box = event.currentTarget.closest('label')!.querySelector('textarea')!; box.value = idea; box.focus(); }}>{idea}</button>)}</span>
              <span className="compact-help">Asiko selalu meminta wajah Indonesia yang realistis. {mode === 'flow' ? 'Gambaran ini juga dipakai sebagai ciri-ciri di setiap adegan.' : 'Hasilnya dibaca Gemini menjadi ciri-ciri untuk setiap adegan.'}</span></label>
            : <>
              <label className="full char-upload">{preview ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={preview} alt="Pratinjau foto"/> : <span><ImagePlus size={28}/> Pilih foto wajah yang jelas, menghadap kamera</span>}
                <input name="photo" type="file" accept="image/png,image/jpeg,image/webp" required onChange={event => { const file = event.currentTarget.files?.[0]; setPreview(file ? URL.createObjectURL(file) : ''); }}/></label>
              <label className="full">Ciri-ciri {listing?.gemini ? <span className="compact-help">(opsional, Gemini membacanya dari foto)</span> : null}
                <textarea name="look" rows={3} maxLength={500} required={!listing?.gemini} minLength={listing?.gemini ? undefined : 20} placeholder="Contoh: perempuan 25 tahun, kulit sawo matang, jilbab krem, blus putih"/></label>
              <label className="full check-row"><input type="checkbox" name="consent" required/> Saya pemilik foto ini atau sudah mendapat izin dari orang di foto untuk memakai wajahnya di video.</label>
            </>}
            <div className="full"><button className="btn btn-primary" type="submit" disabled={busy}>{mode === 'flow' ? <><Sparkles size={16}/> {busy ? 'Mengirim…' : 'Buat lewat Google Flow'}</> : mode === 'generate' ? <><Sparkles size={16}/> {busy ? 'Gemini sedang menggambar…' : 'Buat karakter'}</> : busy ? 'Menyimpan…' : 'Simpan karakter'}</button></div>
          </form>}
        {!azkaMode && !!listing?.flowJobs?.length && <ul className="flow-account-list">{listing.flowJobs.map(job => <li key={job.id}><span>{job.name}<small>{new Date(job.createdAt).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })} WIB · Google Flow</small></span>
          <b>{job.state === 'done' ? 'Selesai' : job.state === 'failed' ? 'Gagal: ' + (job.error ? failName(job.error) : 'coba lagi') : job.state === 'claimed' ? 'Sedang digambar…' : 'Menunggu connector'}</b></li>)}</ul>}
      </section>
      {ops && !azkaMode && <details className="work-card"><summary>Lanjutan · karakter yang sudah ada di Google Flow</summary>
        <p className="compact-help">Dipakai hanya bila belum ada karakter aktif di atas. Tulis namanya persis seperti di proyek Flow.</p>
        <form className="form-grid" onSubmit={submitFlowName}>
          <label className="full">Nama karakter di Flow<input name="characterName" defaultValue={characterName} maxLength={60} placeholder="Contoh: Rani"/></label>
          <div className="full"><button className="btn btn-outline" type="submit">Simpan</button></div>
        </form></details>}
    </> : <section className="work-card char-locked">
      <div className="char-preview" aria-hidden="true">{['Hook', 'Isi', 'Ajakan'].map((label, index) => <span key={label} style={{ ['--i' as string]: index }}><UserRound size={34}/><small>{label}</small></span>)}</div>
      <div>
        <span className="pill pill-accent pill-plain"><Lock size={12}/> Paket Pro & Business</span>
        <h2 style={{ marginTop: 10 }}>Satu wajah yang dikenali penonton</h2>
        <p>Karakter tetap membuat setiap video menampilkan orang yang sama, dari hook sampai ajakan. Penonton mengenali akun Anda lebih cepat.</p>
        <ul className="char-list">{['Wajah konsisten di semua adegan dan video', 'Buat dari foto galeri atau dari prompt dengan Gemini', 'Tanpa membuka Google Flow', 'Suara selalu sesuai pemeran'].map(item => <li key={item}><Check size={16}/>{item}</li>)}</ul>
        <div className="btn-row" style={{ marginTop: 16 }}>
          <Link href={`/checkout?plan=${pro.id}`} className="btn btn-primary">Upgrade ke Pro · <span className="nowrap">{rupiah(pro.price)}</span>/bln <ArrowUpRight size={16}/></Link>
          <Link href="/dashboard/billing" className="btn btn-outline">Bandingkan paket</Link>
        </div>
        <p className="compact-help" style={{ marginTop: 10 }}>Paket Anda sekarang: {plans.find(item => item.id === plan)?.name ?? 'Free'}.</p>
      </div>
    </section>}
  </>;
}
