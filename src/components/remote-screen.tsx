'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from 'react';
import { ArrowLeft, Eye, MousePointerClick, RefreshCw, ShieldCheck, UserPlus, X } from 'lucide-react';

type Tab = { id: string; title: string; url: string };
type Frame = { seq: number; at: number; image: string; width: number; height: number; tabs: Tab[]; tabId: string | null; busy: 'render' | 'post' | null; controlling: boolean; note?: string };
type Machine = { machine: string; busy: boolean; screen?: boolean; profiles?: number };
type Input = Record<string, unknown> & { type: string };

const SPECIAL: Record<string, string> = { Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape', Delete: 'Delete',
  ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight' };
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

// "Layar connector": the connector machine's Chrome window, live. Watching is always allowed (a render's progress);
// clicking and typing only while nothing renders or posts there, and the connector holds new work meanwhile.
// `guide`: opened from Pengaturan to sign in to TikTok or add a Flow account: the steps are shown first.
// `embedded`: shown inside the dashboard (side menu and page title come from there).
export function RemoteScreen({ initialMachine, guide, embedded }: { initialMachine?: string; guide?: 'tiktok' | 'flow'; embedded?: boolean }) {
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [machine, setMachine] = useState(initialMachine ?? '');
  // A requested machine that is unknown or has no screen is never silently
  // replaced by another machine's Chrome: the warning names it and the user
  // picks a machine explicitly.
  const [machineWarning, setMachineWarning] = useState('');
  const [frame, setFrame] = useState<Frame>();
  const [live, setLive] = useState(false);
  const [seen, setSeen] = useState(true);
  const [message, setMessage] = useState('');
  const [typed, setTyped] = useState('');
  const [enterAfter, setEnterAfter] = useState(true);
  const [secret, setSecret] = useState(false);
  const [held, setHeld] = useState(false);
  const [zoom, setZoom] = useState(false);
  const seq = useRef(0);
  const buffer = useRef('');
  const flushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastWheel = useRef(0);

  useEffect(() => {
    fetch('/api/screen', { cache: 'no-store' }).then(r => r.json()).then((value: { machines?: Machine[] }) => {
      const list = value.machines ?? [];
      setMachines(list);
      if (initialMachine) {
        const requested = list.find(item => item.machine === initialMachine);
        if (!requested) {
          setMachine('');
          setMachineWarning(`Mesin “${initialMachine}” tidak melapor ke Asiko, jadi layarnya tidak dibuka. Layar tidak dialihkan ke mesin lain; pilih mesin yang benar di bawah bila perlu.`);
        } else if (requested.screen === false) {
          setMachine('');
          setMachineWarning(`Mesin “${initialMachine}” tidak punya fitur layar, jadi layarnya tidak dibuka. Layar tidak dialihkan ke mesin lain; pilih mesin yang benar di bawah bila perlu.`);
        } else {
          setMachine(initialMachine);
        }
        return;
      }
      setMachine(current => current && list.some(item => item.machine === current) ? current : (list.find(item => item.screen) ?? list[0])?.machine ?? '');
    }).catch(() => setMachines([]));
    // initialMachine is the machine named in the link this page opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Waits for picture after picture while the page is visible; a hidden page stops asking, so the connector stops.
  useEffect(() => {
    if (!machine) return;
    let stop = false;
    let controller: AbortController | undefined;
    seq.current = 0;
    setFrame(undefined);
    async function run() {
      while (!stop) {
        if (document.visibilityState !== 'visible') { await new Promise(resolve => setTimeout(resolve, 1000)); continue; }
        controller = new AbortController();
        try {
          const response = await fetch(`/api/screen?machine=${encodeURIComponent(machine)}&after=${seq.current}`, { cache: 'no-store', signal: controller.signal });
          if (!response.ok) { setMessage(response.status === 401 ? 'Sesi login habis: muat ulang halaman.' : 'Server tidak menjawab.'); await new Promise(resolve => setTimeout(resolve, 3000)); continue; }
          const value = await response.json() as { frame?: Frame; live: boolean; connectorSeen: boolean };
          setLive(value.live); setSeen(value.connectorSeen);
          if (value.frame) { seq.current = value.frame.seq; setFrame(value.frame); if (!value.frame.controlling) setHeld(false); }
        } catch { if (stop) return; await new Promise(resolve => setTimeout(resolve, 2000)); }
      }
    }
    void run();
    return () => { stop = true; controller?.abort(); };
  }, [machine]);

  const busy = frame?.busy ?? null;
  const send = useCallback(async (input: Input) => {
    if (busy && input.type !== 'scan' && input.type !== 'tiktok') { setMessage(`Sedang ${busy === 'post' ? 'memposting' : 'merender'}: tunggu sampai selesai untuk mengklik.`); return; }
    if (input.type !== 'release') setHeld(true);
    const response = await fetch('/api/screen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine, input }) }).catch(() => undefined);
    if (!response?.ok) setMessage('Perintah tidak terkirim. Coba lagi.');
    else if (input.type === 'release') { setHeld(false); setMessage('Jendela dikembalikan ke connector.'); }
  }, [machine, busy]);

  function flush() {
    clearTimeout(flushTimer.current);
    const text = buffer.current; buffer.current = '';
    if (text) void send({ type: 'text', text });
  }
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (SPECIAL[event.key]) { event.preventDefault(); flush(); void send({ type: 'key', key: SPECIAL[event.key] }); return; }
    if (event.key.length === 1) {
      event.preventDefault();
      buffer.current += event.key;
      if (buffer.current.length >= 150) flush();
      else { clearTimeout(flushTimer.current); flushTimer.current = setTimeout(flush, 250); }
    }
  }
  function onClick(event: MouseEvent<HTMLImageElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    flush();
    void send({ type: 'click', x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) });
  }
  function onWheel(event: WheelEvent<HTMLImageElement>) {
    if (busy || Date.now() - lastWheel.current < 250) return;
    lastWheel.current = Date.now();
    const box = event.currentTarget.getBoundingClientRect();
    void send({ type: 'scroll', x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height, dy: Math.max(-1200, Math.min(1200, Math.round(event.deltaY * 2))) });
  }
  function sendTyped() {
    if (!typed) { if (enterAfter) void send({ type: 'key', key: 'Enter' }); return; }
    void send({ type: 'text', text: typed }).then(() => enterAfter ? send({ type: 'key', key: 'Enter' }) : undefined);
    setTyped('');
  }

  const current = frame?.tabs.find(tab => tab.id === frame.tabId);
  const age = frame ? Math.round((Date.now() - frame.at) / 1000) : 0;
  const state = !machine ? '' : !seen ? 'Connector belum terhubung ke fitur layar. Perbarui connector di mesin ini (jalankan lagi perintah pasang).'
    : !frame ? 'Menghubungi connector… (sampai 30 detik)' : !live ? `Gambar terakhir ${age} detik lalu. Connector mungkin sibuk atau mati.`
    : busy ? `Sedang ${busy === 'post' ? 'memposting ke TikTok' : 'merender video'}: Anda bisa melihat, tapi belum bisa mengklik.`
    : held || frame.controlling ? 'Anda sedang memakai jendela ini. Render dan posting baru ditahan sampai Anda menekan Selesai (atau 3 menit tanpa aktivitas).'
    : 'Langsung. Klik gambar untuk mengendalikan jendela.';

  return <div className={'screen-page' + (embedded ? ' screen-embedded' : '')}>
    <div className="screen-head">
      {!embedded && <Link href="/dashboard" className="text-link"><ArrowLeft size={16}/> Dashboard</Link>}
      {embedded ? (machine ? <span className="compact-help">Mesin: <b>{machine}</b></span> : null)
        : <h1>Layar connector{machines?.length === 1 && machine ? <small> · {machine}</small> : null}</h1>}
      {machines && (machines.length > 1 || machineWarning) && machines.length > 0 &&
        <select value={machine} onChange={event => {
          const chosen = machines.find(item => item.machine === event.target.value);
          if (chosen?.screen === false) {
            setMachine('');
            setMachineWarning(`Mesin “${chosen.machine}” tidak punya fitur layar, jadi layarnya tidak dibuka.`);
            return;
          }
          setMachine(event.target.value); setMachineWarning('');
        }} aria-label="Mesin connector">
          {!machine && <option value="">Pilih mesin…</option>}
          {machines.map(item => <option key={item.machine} value={item.machine}>{item.machine}{item.busy ? ' · merender' : ''}{item.screen === false ? ' · tanpa layar' : ''}</option>)}
        </select>}
    </div>
    {machineWarning && <p className="work-notice" role="alert">{machineWarning}</p>}
    {machines && !machines.length && <p className="work-notice">Belum ada connector yang melapor ke Asiko. Nyalakan connector di VPS atau PC dulu.</p>}
    {machine && <>
      <p className="screen-state" data-tone={busy ? 'busy' : !live ? 'bad' : held || frame?.controlling ? 'hold' : 'ok'}>
        {busy || !live ? <Eye size={16}/> : <MousePointerClick size={16}/>} {state}</p>
      {(frame?.note || message) && <p className="compact-help">{frame?.note ?? message}</p>}

      {guide === 'tiktok' && <section className="work-card screen-guide">
        <h2>Login TikTok di sini</h2>
        <ol>
          <li>Tekan <button type="button" className="btn btn-primary btn-small" disabled={!!busy} onClick={() => void send({ type: 'open', target: 'tiktok_login' })}>Buka login TikTok</button> — halamannya tampil di gambar di bawah, tetap di halaman Asiko ini.</li>
          <li>Ketuk kolom pada gambar, lalu ketik lewat kolom <b>Ketik di sini</b> dan tekan <b>Kirim</b>. Saat mengetik kata sandi, centang <b>Sembunyikan</b>.</li>
          <li>Bila TikTok meminta kode verifikasi (SMS/email) atau puzzle, selesaikan di gambar yang sama.</li>
          <li>Setelah masuk, tekan <b>Baca akun TikTok</b>, lalu <b>Selesai</b>. Akun muncul di Pengaturan → TikTok dalam beberapa menit.</li>
        </ol>
      </section>}
      {guide === 'flow' && <section className="work-card screen-guide">
        <h2>Tambah akun Google Flow di sini</h2>
        <ol>
          <li>Tekan <button type="button" className="btn btn-primary btn-small" disabled={!!busy} onClick={() => void send({ type: 'open', target: 'add_google' })}>Buka login Google</button> — halamannya tampil di gambar di bawah, tetap di halaman Asiko ini.</li>
          <li>Ketuk kolom pada gambar, ketik email lewat kolom <b>Ketik di sini</b>, lalu kata sandi (centang <b>Sembunyikan</b>) dan verifikasi.</li>
          <li>Setelah kembali ke Flow, tekan <b>Pindai akun Flow</b>, lalu <b>Selesai</b>.</li>
        </ol>
      </section>}
      <section className="screen-safe" aria-label="Keamanan login">
        <p><ShieldCheck size={16}/> <b>Keamanan login Anda</b></p>
        <ul>
          <li>Login terjadi di jendela Chrome connector milik Anda sendiri (PC atau VPS Anda), bukan di komputer orang lain.</li>
          <li>Ketikan dan gambar layar dikirim lewat koneksi terenkripsi (HTTPS) dan langsung diteruskan; Asiko <b>tidak menyimpan</b> kata sandi, kode verifikasi, maupun gambar layar.</li>
          <li>Yang dicatat Asiko hanya nama akun (username TikTok / email Flow) supaya tahu akun mana yang siap. Kata sandi dan sesi login tetap di Chrome connector.</li>
          <li>Hanya admin akun Asiko ini yang bisa membuka layar ini. Saran: aktifkan verifikasi 2 langkah di TikTok dan Google.</li>
        </ul>
      </section>

      <div className="screen-tools">
        {guide !== 'tiktok' && <>
          <button type="button" className={'btn btn-small ' + (guide ? 'btn-outline' : 'btn-primary')} disabled={!!busy} onClick={() => void send({ type: 'open', target: 'add_google' })}><UserPlus size={15}/> Tambah akun Google (Flow)</button>
          <button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'scan' })}>Pindai akun Flow</button>
          <button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'open', target: 'flow' })}>Buka Flow</button>
        </>}
        {guide !== 'flow' && <>
          <button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'open', target: 'tiktok_studio' })}>Buka TikTok</button>
          <button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'tiktok' })}>Baca akun TikTok</button>
        </>}
        <button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'back' })}>Kembali</button>
        <button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'reload' })} aria-label="Muat ulang tab"><RefreshCw size={15}/></button>
        <button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'scroll', x: 0.5, y: 0.5, dy: -500 })} aria-label="Gulir ke atas">↑</button>
        <button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'scroll', x: 0.5, y: 0.5, dy: 500 })} aria-label="Gulir ke bawah">↓</button>
        <button type="button" className="btn btn-outline btn-small" aria-pressed={zoom} onClick={() => setZoom(value => !value)}>{zoom ? 'Pas layar' : 'Perbesar'}</button>
        {(held || frame?.controlling) && <button type="button" className="btn btn-dark btn-small" onClick={() => void send({ type: 'release' })}>Selesai</button>}
      </div>

      {!!frame?.tabs.length && <div className="screen-tabs" role="tablist" aria-label="Tab Chrome">
        {frame.tabs.map(tab => <span key={tab.id} className="screen-tab" data-active={tab.id === frame.tabId}>
          <button type="button" role="tab" aria-selected={tab.id === frame.tabId} disabled={!!busy} title={tab.url} onClick={() => void send({ type: 'tab', tabId: tab.id })}>
            {tab.title || host(tab.url) || 'Tab'}<small>{host(tab.url)}</small></button>
          {frame.tabs.length > 1 && !busy && <button type="button" aria-label={'Tutup ' + (tab.title || 'tab')} onClick={() => { if (confirm('Tutup tab ini?')) void send({ type: 'close', tabId: tab.id }); }}><X size={13}/></button>}
        </span>)}
      </div>}

      <div className="screen-view" data-zoom={zoom} tabIndex={0} onKeyDown={onKey} onPaste={event => { const text = event.clipboardData.getData('text').slice(0, 200); if (text) { event.preventDefault(); flush(); void send({ type: 'text', text }); } }}
        aria-label="Layar Chrome connector. Klik untuk mengendalikan, lalu ketik langsung.">
        {frame?.image
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={'data:image/jpeg;base64,' + frame.image} alt={'Layar ' + (current?.title ?? 'Chrome')} width={frame.width} height={frame.height} onClick={onClick} onWheel={onWheel} draggable={false} data-busy={!!busy}/>
          : <div className="screen-empty">{frame ? frame.note ?? 'Tidak ada gambar dari tab ini.' : 'Menunggu gambar pertama…'}</div>}
      </div>

      <div className="screen-type">
        <input type={secret ? 'password' : 'text'} value={typed} onChange={event => setTyped(event.target.value)} maxLength={200} placeholder="Ketik di sini lalu Kirim" disabled={!!busy}
          autoComplete={secret ? 'new-password' : 'off'} autoCapitalize="off" spellCheck={false} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); sendTyped(); } }}/>
        <label className="screen-check"><input type="checkbox" checked={secret} onChange={event => setSecret(event.target.checked)}/> Sembunyikan</label>
        <label className="screen-check"><input type="checkbox" checked={enterAfter} onChange={event => setEnterAfter(event.target.checked)}/> lalu Enter</label>
        <button type="button" className="btn btn-dark btn-small" disabled={!!busy} onClick={sendTyped}>Kirim</button>
        {(['Backspace', 'Tab', 'Escape'] as const).map(key => <button key={key} type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'key', key })}>{key === 'Escape' ? 'Esc' : key}</button>)}
      </div>

      {!guide && <details className="work-card screen-help" open={!frame?.controlling && !held}>
        <summary>Cara menambah akun Flow di mesin ini</summary>
        <ol>
          <li>Pastikan tidak sedang merender (tulisan di atas tidak menyebut “merender”).</li>
          <li>Tekan <b>Tambah akun Google (Flow)</b>. Halaman login Google tampil di gambar di bawah (tetap di halaman Asiko ini).</li>
          <li>Klik kolom email pada gambar, ketik emailnya (di komputer: ketik langsung; di HP: pakai kolom “Ketik di sini”), lalu lanjut ke kata sandi dan verifikasi.</li>
          <li>Setelah kembali ke Flow, tekan <b>Pindai akun Flow</b>. Akun baru muncul di popup status beserta kreditnya.</li>
          <li>Tekan <b>Selesai</b> agar connector kembali merender dan memposting.</li>
        </ol>
              </details>}
    </>}
  </div>;
}
