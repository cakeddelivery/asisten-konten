'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { ArrowUpRight, Eye, EyeOff, KeyRound, Sparkles } from 'lucide-react';
import { AgentAvatar } from './agent-avatar';
import { checkKeyInBrowser, forgetGeminiSettings, geminiErrorMessage, modelsInBrowser } from '@/lib/gemini-browser';
import { defaultModels } from '@/lib/gemini-core';

export type GeminiModel = { id: string; label: string };
export type GeminiState = { connected: false; loadError?: boolean } | { connected: true; hint: string; textModel: string; imageModel: string; connectedAt: number; mode?: 'server' | 'browser'; models?: { text: GeminiModel[]; image: GeminiModel[] } };

// Status of the account's Gemini key, shared by the pages that use it.
export function useGemini(withModels = false) {
  const [state, setState] = useState<GeminiState>();
  async function reload() {
    try {
      const response = await fetch('/api/account/ai' + (withModels ? '?models=1' : ''), { cache: 'no-store' });
      const data = await response.json();
      // In browser mode the server cannot reach Gemini, so the browser lists the models itself.
      if (response.ok && withModels && data.connected && data.mode === 'browser') {
        try { setState({ ...data, models: await modelsInBrowser() }); } catch { setState(data); }
      } else if (response.ok) setState(data);
      else if (withModels) {
        // The key is stored but the model list failed (quota, network): show the status without the list.
        const plain = await fetch('/api/account/ai', { cache: 'no-store' }).then(r => r.json());
        setState(plain);
      }
    } catch { setState(current => current?.connected ? current : { connected: false, loadError: true }); }
  }
  useEffect(() => { void reload(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { gemini: state, reload, setGemini: setState };
}

const geminiJobs = [
  ['Raka', 'Riset ide dan tren, dengan pencarian Google'],
  ['Sari', 'Naskah, caption, dan hashtag'],
  ['Bima', 'Kalimat dan arahan adegan video'],
  ['Karakter', 'Gambar karakter dari prompt dan membaca foto karakter'],
] as const;

// Akun & koneksi → AI Gemini: the account's own key from Google AI Studio, and the models the AI team uses.
export function GeminiSettings() {
  const { gemini, reload, setGemini } = useGemini(true);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  const [message, setMessage] = useState('');
  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = String(new FormData(form).get('geminiKey') ?? '').replace(/\s+/g, '');
    if (!key) return;
    setBusy(true); setMessage('');
    try {
      const put = (body: object) => fetch('/api/account/ai', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      let response = await put({ key });
      let data = await response.json();
      let viaBrowser = false;
      if (!response.ok && data.code === 'location') {
        // Google refuses the Asiko server's region. Check the key from this browser instead and use it from here.
        try {
          const models = await checkKeyInBrowser(key);
          if (!models.text.length) throw Error();
          const chosen = defaultModels(models);
          response = await put({ key, browser: { textModel: chosen.text, imageModel: chosen.image } });
          data = await response.json(); viaBrowser = true;
        } catch (error) { setMessage(geminiErrorMessage(error)); return; }
      }
      if (!response.ok) { setMessage((data.message ?? 'API key belum bisa disambungkan.') + (data.detail ? ' Pesan dari Google: ' + data.detail : '')); return; }
      form.reset(); forgetGeminiSettings();
      setMessage(viaBrowser ? 'Gemini tersambung. Server Asiko berada di wilayah yang belum didukung Gemini, jadi tim AI memanggil Gemini langsung dari browser Anda.' : 'Gemini tersambung. Tim AI sekarang bekerja dengan Gemini.');
      await reload();
    } catch { setMessage('API key belum bisa disambungkan. Coba lagi.'); }
    finally { setBusy(false); }
  }
  async function saveModels(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/account/ai', { method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ textModel: String(form.get('textModel') ?? ''), ...(form.has('imageModel') ? { imageModel: String(form.get('imageModel') ?? '') } : {}) }) });
      if (!response.ok) throw Error();
      const data = await response.json();
      setGemini(current => current?.connected && data.connected ? { ...data, models: current.models } : data);
      forgetGeminiSettings();
      setMessage('Model tersimpan.');
    } catch { setMessage('Model belum tersimpan. Coba lagi.'); }
    finally { setBusy(false); }
  }
  // Browser mode: the server tries Gemini again (its location may be accepted now, or a relay is set up).
  async function serverCheck() {
    setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/account/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'server_check' }) });
      const data = await response.json();
      if (!response.ok) throw Error();
      forgetGeminiSettings();
      if (data.serverCheck === 'server') { setMessage('Berhasil: server Asiko sekarang bisa memakai Gemini. Autopilot menulis caption dan naskah dengan Gemini.'); await reload(); }
      else setMessage(data.serverCheck === 'location'
        ? 'Google masih menolak lokasi server Asiko. Pasang relay Gemini (lihat panduan di bawah), lalu coba lagi.'
        : 'Server belum bisa memakai Gemini (' + String(data.serverCheck) + '). Coba lagi nanti.');
    } catch { setMessage('Pemeriksaan gagal. Coba lagi.'); }
    finally { setBusy(false); }
  }
  async function disconnect() {
    if (!window.confirm('Putuskan Gemini? Tim AI kembali memakai template bawaan.')) return;
    setBusy(true);
    try { await fetch('/api/account/ai', { method: 'DELETE' }); forgetGeminiSettings(); setGemini({ connected: false }); setMessage('Gemini diputuskan.'); }
    finally { setBusy(false); }
  }
  return <section className="work-card" id="gemini" aria-labelledby="gemini-heading">
    <div className="section-title-row"><div><h2 id="gemini-heading"><Sparkles size={18} style={{ verticalAlign: '-3px' }}/> AI Gemini</h2>
      <p className="compact-help">Pakai API key Gemini dari akun Google Anda sendiri. Batas pemakaian dan biayanya mengikuti akun Google itu, bukan Asiko.</p></div>
      {gemini && <span className={'pill ' + (gemini.connected ? 'pill-ok' : 'pill-plain')}>{gemini.connected ? gemini.mode === 'browser' ? 'Tersambung (browser saja)' : 'Tersambung' : gemini.loadError ? 'Status belum terbaca' : 'Belum tersambung'}</span>}</div>
    {message && <p className="work-notice" role="status">{message}</p>}
    {!gemini ? <p className="compact-help" role="status">Memuat…</p> : !gemini.connected && gemini.loadError ? <p className="work-notice" role="alert">Status Gemini belum terbaca (jaringan/server). Ini bukan berarti Gemini belum tersambung. <button type="button" className="btn btn-outline btn-small" onClick={() => void reload()}>Coba lagi</button></p> : !gemini.connected ? <>
      <ol className="char-steps">
        <li>Buka <a className="text-link" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio <ArrowUpRight size={14}/></a> dan login dengan akun Google Anda.</li>
        <li>Klik <b>Create API key</b>, lalu salin key-nya.</li>
        <li>Tempel di bawah. Asiko mengeceknya ke Google, lalu menyimpannya terenkripsi.</li>
      </ol>
      <form className="form-grid" onSubmit={connect}>
        <label className="full">API key Gemini<span className="pass-field">
          <input name="geminiKey" type={shown ? 'text' : 'password'} autoComplete="off" spellCheck={false} required minLength={20} maxLength={200} placeholder="Tempel API key dari Google AI Studio"/>
          <button type="button" onClick={() => setShown(value => !value)} aria-label={shown ? 'Sembunyikan key' : 'Tampilkan key'} aria-pressed={shown}>{shown ? <EyeOff size={18}/> : <Eye size={18}/>}</button>
        </span><span className="compact-help">Key gratis cukup untuk mulai. Key dengan billing aktif di Google bisa memakai model yang lebih kuat dengan batas lebih longgar.</span></label>
        <div className="full"><button className="btn btn-primary" type="submit" disabled={busy}><KeyRound size={16}/> {busy ? 'Mengecek ke Google…' : 'Sambungkan Gemini'}</button></div>
      </form>
    </> : <>
      <p className="compact-help">Key berakhiran <b>…{gemini.hint}</b> · tersambung {new Date(gemini.connectedAt).toLocaleDateString('id-ID', { dateStyle: 'medium' })}. Key tidak pernah ditampilkan lagi.</p>
      {gemini.mode === 'browser' && <div className="work-notice">
        <p>Google menolak lokasi server Asiko, jadi Gemini sekarang hanya bekerja dari browser Anda: saat Anda membuat brief di dashboard. <b>Autopilot</b> berjalan di server tanpa browser, jadi selama ini ia memakai penulis cadangan.</p>
        <p className="compact-help">Agar server bisa memakai Gemini: biarkan connector di VPS atau PC Anda (di Indonesia) menyala. Connector versi terbaru meneruskan permintaan Gemini dari server, lalu tekan tombol ini. Asiko juga mencoba sendiri setiap 10 menit selama connector menyala. Cara lain: relay Cloudflare (<code>docs/gemini-relay.md</code>).</p>
        <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={serverCheck}>{busy ? 'Memeriksa…' : 'Coba lagi dari server'}</button>
      </div>}
      <form className="form-grid align-start" onSubmit={saveModels}>
        <label>Model untuk menulis &amp; riset
          {gemini.models ? <select name="textModel" defaultValue={gemini.textModel} key={'t' + gemini.textModel}>{gemini.models.text.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}</select>
            : <input name="textModel" defaultValue={gemini.textModel} readOnly/>}
          <span className="compact-help">Urutan teratas paling kuat. Model Pro lebih bagus tapi batas gratisnya lebih kecil.</span></label>
        <label>Model untuk gambar karakter
          {gemini.models?.image.length ? <select name="imageModel" defaultValue={gemini.imageModel} key={'i' + gemini.imageModel}>{gemini.models.image.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}</select>
            : <input value={gemini.imageModel || 'Tidak tersedia untuk key ini'} readOnly/>}
        </label>
        {!gemini.models && <p className="full compact-help">Daftar model belum bisa dimuat dari Google. Muat ulang halaman untuk mencoba lagi.</p>}
        <div className="btn-row full"><button className="btn btn-dark" type="submit" disabled={busy || !gemini.models}>Simpan model</button><button className="btn btn-ghost" type="button" disabled={busy} onClick={disconnect}>Putuskan Gemini</button></div>
      </form>
    </>}
    <ul className="ai-team-list">{geminiJobs.map(([name, job]) => <li key={name}>{name === 'Karakter' ? <span className="ai-worker-avatar"><Sparkles size={15}/></span> : <AgentAvatar name={name}/>}<b>{name}</b><span>{job}</span></li>)}</ul>
  </section>;
}
