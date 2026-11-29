'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { ArrowUpRight, Check, Lock, Mic, UserRound } from 'lucide-react';
import { plans, rupiah } from '@/lib/plans';

// Karakter: who appears and speaks in the videos. The voice is for every plan; a fixed character (a Flow character
// with reference photos, used by name in every scene) is part of Pro and Business, and shown with an upgrade offer
// on the other plans so people know it exists.
export function CharacterPage({ plan, voice, characterName, production, save }: {
  plan: string; voice: string; characterName: string; production: boolean;
  save: (value: { voice: 'female' | 'male'; characterName?: string }) => Promise<boolean>;
}) {
  const unlocked = plan === 'PRO' || plan === 'BUSINESS';
  const [notice, setNotice] = useState('');
  const pro = plans.find(item => item.id === 'PRO')!;
  async function submitVoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get('voice') === 'male' ? 'male' : 'female';
    if (await save({ voice: value, characterName })) setNotice('Suara video tersimpan.');
  }
  async function submitCharacter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('characterName') ?? '').trim().slice(0, 60);
    if (await save({ voice: voice === 'male' ? 'male' : 'female', characterName: name || undefined })) setNotice(name ? `Karakter "${name}" dipakai di video berikutnya.` : 'Video kembali memakai pemeran bawaan.');
  }
  return <>
    {notice && <p className="work-notice" role="status">{notice}</p>}
    <section className="work-card">
      <div className="section-title-row"><div><h2><Mic size={18} style={{ verticalAlign: '-3px' }}/> Suara video</h2><p className="compact-help">Semua paket. Pemeran di video selalu sesuai suara ini.</p></div></div>
      <form className="form-grid" onSubmit={submitVoice}>
        <label>Pemeran & suara<select name="voice" defaultValue={voice === 'male' ? 'male' : 'female'}><option value="female">Perempuan</option><option value="male">Laki-laki</option></select></label>
        <div className="full"><button className="btn btn-dark" type="submit">Simpan suara</button></div>
      </form>
    </section>
    {unlocked ? <section className="work-card">
      <div className="section-title-row"><div><h2><UserRound size={18} style={{ verticalAlign: '-3px' }}/> Karakter tetap</h2><p className="compact-help">Wajah yang sama di setiap video, dari karakter di proyek Google Flow Anda.</p></div><span className="pill pill-ok">Aktif di paket Anda</span></div>
      <ol className="char-steps"><li>Di Google Flow, buat karakter dan unggah foto referensinya.</li><li>Tulis namanya di sini, persis seperti di Flow.</li><li>Video berikutnya memakai karakter itu di setiap adegan.</li></ol>
      <form className="form-grid" onSubmit={submitCharacter}>
        <label className="full">Nama karakter di Flow<input name="characterName" defaultValue={characterName} maxLength={60} placeholder="Contoh: Rani"/>
          <span className="compact-help">Kosongkan untuk memakai pemeran bawaan.{!production && ' Berlaku setelah produksi otomatis aktif untuk akun Anda.'}</span></label>
        <div className="full"><button className="btn btn-primary" type="submit">Simpan karakter</button></div>
      </form>
    </section>
    : <section className="work-card char-locked">
      <div className="char-preview" aria-hidden="true">{['Hook', 'Isi', 'Ajakan'].map((label, index) => <span key={label} style={{ ['--i' as string]: index }}><UserRound size={34}/><small>{label}</small></span>)}</div>
      <div>
        <span className="pill pill-accent pill-plain"><Lock size={12}/> Paket Pro & Business</span>
        <h2 style={{ marginTop: 10 }}>Satu wajah yang dikenali penonton</h2>
        <p>Karakter tetap membuat setiap video menampilkan orang yang sama, dari hook sampai ajakan. Penonton mengenali akun Anda lebih cepat.</p>
        <ul className="char-list">{['Wajah konsisten di semua adegan dan video', 'Memakai foto referensi Anda di Google Flow', 'Suara selalu sesuai pemeran'].map(item => <li key={item}><Check size={16}/>{item}</li>)}</ul>
        <div className="btn-row" style={{ marginTop: 16 }}>
          <Link href={`/checkout?plan=${pro.id}`} className="btn btn-primary">Upgrade ke Pro · <span className="nowrap">{rupiah(pro.price)}</span>/bln <ArrowUpRight size={16}/></Link>
          <Link href="/dashboard/billing" className="btn btn-outline">Bandingkan paket</Link>
        </div>
        <p className="compact-help" style={{ marginTop: 10 }}>Paket Anda sekarang: {plans.find(item => item.id === plan)?.name ?? 'Free'}.</p>
      </div>
    </section>}
  </>;
}
