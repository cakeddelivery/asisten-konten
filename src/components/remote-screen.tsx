'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from 'react';
import { ArrowLeft, Eye, MousePointerClick, RefreshCw, ShieldCheck, UserPlus, X } from 'lucide-react';
import { VersionInfoPanel } from './version-info';
import type { ConnectorBundleInfo, WebVersionInfo } from '@/lib/version-info';

type Tab = { id: string; title: string; url: string };
type Frame = { seq: number; at: number; image: string; width: number; height: number; tabs: Tab[]; tabId: string | null; busy: 'render' | 'post' | null; controlling: boolean; note?: string };
export type ScreenMachine = {
  machine: string; busy: boolean; screen?: boolean; profiles?: number;
  // Freshness of the machine's last report. Both must be present and fresh
  // before a machine may be selected: unknown freshness is NOT fresh
  // (review PR #59, Sedang 6). The /api/screen list must carry these fields
  // per machine (fresh: boolean, reportedAt: epoch ms).
  fresh?: boolean; reportedAt?: number;
  version?: string; release?: number; briefVersion?: string;
  update?: { state?: string; at?: string; fromRelease?: number; toRelease?: number; note?: string } | null;
};
type Machine = ScreenMachine;

/** A machine whose screen may be opened: has a screen and reports
 * freshly. The fresh flag alone is not proof: reportedAt itself must be
 * recent (90 s, small clock skew allowed), so a stale row carrying
 * fresh:true never opens the screen. */
export const screenMachineEligible = (item: ScreenMachine | undefined, now = Date.now()): boolean =>
  !!item && item.screen === true && item.fresh === true &&
  typeof item.reportedAt === 'number' && Number.isFinite(item.reportedAt) &&
  now - item.reportedAt <= 90_000 && item.reportedAt - now <= 30_000;

/**
 * Machines offered in the Layar connector dropdown: only machines that
 * actually have a screen (Desktop + VPS). Machines without a screen
 * (`screen !== true`, e.g. the legacy `default` / old VM rows) are never
 * picker options — they stay folded away in the "Mesin lama" panel in
 * pc-status instead. A screen machine that is merely stale still shows
 * (disabled, with its freshness label) so the user can see why it cannot
 * open yet; only the no-screen rows are hidden.
 */
export const screenDropdownMachines = (machines: readonly ScreenMachine[]): ScreenMachine[] =>
  machines.filter(item => item.screen === true);

export function machineFreshnessLabel(item: ScreenMachine, now = Date.now()): string {
  if (item.screen === false) return 'tanpa layar';
  if (screenMachineEligible(item, now)) return 'laporan segar';
  const age = typeof item.reportedAt === 'number' && Number.isFinite(item.reportedAt)
    ? Math.max(0, Math.round((now - item.reportedAt) / 1000)) : null;
  if (item.fresh === false)
    return age === null ? 'laporan basi' : `laporan basi (${age} detik lalu)`;
  return 'kesegaran laporan tidak diketahui';
}

/**
 * Which machine the screen opens on, never silently:
 * - a machine named in the link opens only when it is eligible (screen +
 *   fresh); otherwise nothing opens and the warning names the reason —
 *   never a fallback to another machine's Chrome;
 * - without a named machine, the machine currently working opens by
 *   default; if none is working, the VPS opens; never an empty picker
 *   while a fresh eligible machine exists.
 */
export function chooseScreenMachine(
  machines: readonly ScreenMachine[],
  initialMachine?: string,
): { machine: string; warning: string } {
  if (initialMachine) {
    const requested = machines.find(item => item.machine === initialMachine);
    if (!requested) return { machine: '', warning:
      `Mesin “${initialMachine}” tidak melapor ke Asiko, jadi layarnya tidak dibuka. Layar tidak dialihkan ke mesin lain; pilih mesin yang benar di bawah bila perlu.` };
    if (requested.screen === false) return { machine: '', warning:
      `Mesin “${initialMachine}” tidak punya fitur layar, jadi layarnya tidak dibuka. Layar tidak dialihkan ke mesin lain; pilih mesin yang benar di bawah bila perlu.` };
    if (!screenMachineEligible(requested)) return { machine: '', warning:
      `Mesin “${initialMachine}” ${machineFreshnessLabel(requested)}, jadi layarnya tidak dibuka agar tidak masuk ke jendela yang salah atau sudah mati. Layar tidak dialihkan ke mesin lain; pilih mesin yang benar di bawah bila perlu.` };
    return { machine: initialMachine, warning: '' };
  }
  const eligible = machines.filter(item => screenMachineEligible(item));
  if (eligible.length) {
    const working = eligible.find(item => item.busy);
    const vps = eligible.find(item => /^(VM-|VPS)/i.test(item.machine) || /vps/i.test(item.machine));
    return { machine: (working ?? vps ?? eligible[0]).machine, warning: '' };
  }
  if (machines.length) return { machine: '', warning:
    'Belum ada mesin connector yang melapor segar dengan fitur layar, jadi layar tidak dibuka. Nyalakan connector, lalu tunggu laporannya segar.' };
  return { machine: '', warning: '' };
}
type Input = Record<string, unknown> & { type: string };

/**
 * Whether an input may be sent to the selected machine right now: the
 * machine must still be eligible in the latest list (fresh + screen),
 * exactly as the frame loop requires. Release is always allowed (giving
 * the window back is safe even when the report just went stale); every
 * click/key/open/scan to a stale or unknown machine is refused here,
 * not only by disabled buttons.
 */
export function screenInputAllowed(
  machines: readonly ScreenMachine[] | null,
  machine: string,
  inputType: string,
): boolean {
  if (inputType === 'release') return !!machine;
  return !!machine && (machines ?? []).some(item =>
    item.machine === machine && screenMachineEligible(item));
}

/**
 * Whether the "Anda sedang memakai jendela ini" banner shows. After the user
 * presses Selesai and the window is handed back (`released`), the banner is
 * gone immediately — the last frame may still carry controlling:true until
 * the connector's next frame, and that stale flag must not keep the banner
 * (or the Selesai button) alive. Any new input clears `released` first.
 */
export const screenControlling = (held: boolean, frameControlling: boolean | undefined, released: boolean): boolean =>
  !released && (held || !!frameControlling);

/** Busy gate from the frame, only while that frame is fresh (audit
 * 2026-12-21): a stale frame's busy:'render' kept clicks locked and the
 * label said "merender" long after the work ended. A frame older than
 * the live window (15 s, same as the server) proves nothing. */
export const SCREEN_FRAME_FRESH_MS = 15_000;
export function screenBusyOf(
  frame: { busy?: 'render' | 'post' | null; at?: number } | undefined,
  now = Date.now(),
): 'render' | 'post' | null {
  if (!frame?.busy || typeof frame.at !== 'number') return null;
  return now - frame.at <= SCREEN_FRAME_FRESH_MS ? frame.busy : null;
}
/** Machine-list busy label: worker.busy covers render/storyboard/post/
 * maintenance, so it must not claim "merender" specifically. */
export const screenMachineBusyLabel = (busy: boolean | undefined, azkaMode = false): string =>
  busy ? (azkaMode ? ' · sibuk posting' : ' · sibuk (render/storyboard/posting)') : '';

const SPECIAL: Record<string, string> = { Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape', Delete: 'Delete',
  ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight' };
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

// "Layar connector": the connector machine's Chrome window, live. Watching is always allowed (a render's progress);
// clicking and typing only while nothing renders or posts there, and the connector holds new work meanwhile.
// `guide`: opened from Pengaturan to sign in to TikTok or add a Flow account: the steps are shown first.
// `embedded`: shown inside the dashboard (side menu and page title come from there).
export function RemoteScreen({ initialMachine, guide: guideProp, embedded, azkaMode = false }: { initialMachine?: string; guide?: 'tiktok' | 'flow'; embedded?: boolean; azkaMode?: boolean }) {
  // Mode azka: layar ini hanya untuk login/posting TikTok; panduan dan
  // tombol Google Flow tidak ditampilkan.
  const guide = azkaMode && guideProp === 'flow' ? 'tiktok' as const : guideProp;
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [webVersion, setWebVersion] = useState<WebVersionInfo | undefined>(undefined);
  const [connectorBundle, setConnectorBundle] = useState<ConnectorBundleInfo | undefined>(undefined);
  // Never start from the machine named in the URL: no frame is fetched
  // until the machine list has been loaded and that machine validated
  // fresh with a screen (chooseScreenMachine / an explicit eligible pick).
  const [machine, setMachine] = useState('');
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
  // Selesai pressed and the window handed back: suppresses the controlling
  // banner until the user takes the window again (see screenControlling).
  const [released, setReleased] = useState(false);
  const seq = useRef(0);
  const buffer = useRef('');
  const flushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastWheel = useRef(0);

  const userPicked = useRef(false);
  useEffect(() => {
    let stop = false;
    async function loadMachines() {
      try {
        const value = await fetch('/api/screen', { cache: 'no-store' })
          .then(async r => {
            if (!r.ok) throw new Error('screen_list_failed');
            return r.json() as Promise<{ machines?: Machine[]; webVersion?: WebVersionInfo; connectorBundle?: ConnectorBundleInfo }>;
          });
        if (stop) return;
        const list = value.machines ?? [];
        setMachines(list);
        setWebVersion(value.webVersion);
        setConnectorBundle(value.connectorBundle);
        // An explicit user pick stands; freshness of that machine is shown
        // below instead of silently switching machines mid-session.
        if (userPicked.current) return;
        const choice = chooseScreenMachine(list, initialMachine);
        setMachine(choice.machine);
        setMachineWarning(choice.warning);
      } catch {
        if (stop) return;
        // A failed refresh clears the list: keeping the last known
        // machines would offer screens that may no longer exist or be
        // controllable, with no bound on how stale they are.
        setMachines([]);
        setMachine('');
        setFrame(undefined);
        setMachineWarning('Daftar mesin connector tidak bisa dimuat; daftar lama dibersihkan agar layar basi tidak dibuka. Coba lagi sebentar.');
      }
    }
    void loadMachines();
    // The list is refreshed, not read once: a machine that starts reporting
    // freshly (or goes stale) is reflected without reloading the page.
    const timer = setInterval(() => { void loadMachines(); }, 15_000);
    return () => { stop = true; clearInterval(timer); };
    // initialMachine is the machine named in the link this page opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The frame loop runs only for a machine the latest list still shows
  // eligible (fresh + screen): a machine that goes stale mid-view stops
  // being fetched instead of showing a dead/wrong window as live.
  const machineEligible = !!machine && (machines ?? []).some(item =>
    item.machine === machine && screenMachineEligible(item));
  // Waits for picture after picture while the page is visible; a hidden page stops asking, so the connector stops.
  useEffect(() => {
    if (!machine || !machineEligible) return;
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
          if (value.frame) { seq.current = value.frame.seq; setFrame(value.frame); if (!value.frame.controlling) { setHeld(false); setReleased(false); } }
        } catch { if (stop) return; await new Promise(resolve => setTimeout(resolve, 2000)); }
      }
    }
    void run();
    return () => { stop = true; controller?.abort(); };
  }, [machine, machineEligible]);

  const busy = screenBusyOf(frame);
  const send = useCallback(async (input: Input) => {
    if (!screenInputAllowed(machines, machine, input.type)) {
      setMessage('Mesin ini tidak lagi melapor segar dengan fitur layar, jadi perintah tidak dikirim. Pilih mesin yang benar di atas.');
      return;
    }
    // Scan and TikTok-read move/inspect the same Chrome window a render
    // or post is using, so they wait like every other action; only
    // release (handing the window back) is always allowed.
    if (busy && input.type !== 'release') { setMessage(`Sedang ${busy === 'post' ? 'memposting' : azkaMode ? 'sibuk posting' : 'sibuk (render/storyboard)'}: tunggu sampai selesai untuk mengklik.`); return; }
    if (input.type !== 'release') { setHeld(true); setReleased(false); }
    const response = await fetch('/api/screen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine, input }) }).catch(() => undefined);
    if (!response?.ok) setMessage('Perintah tidak terkirim. Coba lagi.');
    // Handed back: banner and Selesai button disappear now, not whenever the
    // next frame happens to report controlling:false.
    else if (input.type === 'release') { setHeld(false); setReleased(true); setMessage(azkaMode ? 'Jendela dikembalikan ke connector posting. Posting bisa jalan lagi.' : 'Jendela dikembalikan ke connector. Render dan posting bisa jalan lagi.'); }
  }, [machine, machines, busy]);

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

  // Dropdown options: screen machines only (Desktop + VPS). No-screen
  // legacy rows never appear here; see screenDropdownMachines.
  const dropdownMachines = screenDropdownMachines(machines ?? []).filter(item => !azkaMode || item.fresh === true);
  const controlling = screenControlling(held, frame?.controlling, released);
  const current = frame?.tabs.find(tab => tab.id === frame.tabId);
  const age = frame ? Math.round((Date.now() - frame.at) / 1000) : 0;
  const state = !machine ? '' : !seen ? 'Connector belum terhubung ke fitur layar. Perbarui connector di mesin ini (jalankan lagi perintah pasang).'
    : !frame ? 'Menghubungi connector… (sampai 30 detik)' : !live ? `Gambar terakhir ${age} detik lalu. Connector mungkin sibuk atau mati.`
    : busy ? `Sedang ${busy === 'post' ? 'memposting ke TikTok' : azkaMode ? 'sibuk posting' : 'sibuk membuat video/storyboard'}: Anda bisa melihat, tapi belum bisa mengklik.`
    : controlling ? 'Anda sedang memakai jendela ini. Render dan posting baru ditahan sampai Anda menekan Selesai (atau 3 menit tanpa aktivitas).'
    : 'Langsung. Klik gambar untuk mengendalikan jendela.';

  return <div className={'screen-page' + (embedded ? ' screen-embedded' : '')}>
    <div className="screen-head">
      {!embedded && <Link href="/dashboard" className="text-link"><ArrowLeft size={16}/> Dashboard</Link>}
      {embedded ? (machine ? <span className="compact-help">Mesin: <b>{machine}</b></span> : null)
        : <h1>Layar connector{dropdownMachines.length === 1 && machine ? <small> · {machine}</small> : null}</h1>}
      {dropdownMachines.length > 0 && (dropdownMachines.length > 1 || machineWarning || !machine) &&
        <select value={machine} onChange={event => {
          const chosen = dropdownMachines.find(item => item.machine === event.target.value);
          if (!screenMachineEligible(chosen)) {
            setMachine('');
            setMachineWarning(chosen
              ? `Mesin “${chosen.machine}” ${machineFreshnessLabel(chosen)}, jadi layarnya tidak dibuka.`
              : '');
            return;
          }
          userPicked.current = true;
          setHeld(false); setReleased(false); setMessage('');
          setMachine(event.target.value); setMachineWarning('');
        }} aria-label="Mesin connector">
          {!machine && <option value="">Pilih mesin…</option>}
          {dropdownMachines.map(item => <option key={item.machine} value={item.machine} disabled={!screenMachineEligible(item)}>
            {item.machine}{screenMachineBusyLabel(item.busy, azkaMode)} · {machineFreshnessLabel(item)}
          </option>)}
        </select>}
    </div>
    {machineWarning && <p className="work-notice" role="alert">{machineWarning}</p>}
    {machine && machines?.find(item => item.machine === machine) &&
      <p className="compact-help">Mesin {machine}: {machineFreshnessLabel(machines.find(item => item.machine === machine)!)}
        {machines.find(item => item.machine === machine)?.fresh !== true
          ? ' — laporan terakhir tidak segar, gambar di bawah bisa jadi bukan keadaan sekarang.' : ''}</p>}
    <VersionInfoPanel webVersion={webVersion} connectorBundle={connectorBundle} machines={machines ?? undefined} highlightMachine={machine || undefined} azkaMode={azkaMode}/>
    {machines && !machines.length && <p className="work-notice">{azkaMode ? 'Connector posting TikTok belum melapor segar.' : 'Belum ada connector yang melapor ke Asiko. Nyalakan connector di VPS atau PC dulu.'}</p>}
    {machine && <>
      <p className="screen-state" data-tone={busy ? 'busy' : !live ? 'bad' : controlling ? 'hold' : 'ok'}>
        {busy || !live ? <Eye size={16}/> : <MousePointerClick size={16}/>} {state}</p>
      {(message || frame?.note) && <p className="compact-help">{message || frame?.note}</p>}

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
      <details className="screen-safe">
        <summary><ShieldCheck size={16}/> <b>Keamanan login Anda</b></summary>
        <ul>
          <li>Login terjadi di jendela Chrome connector milik Anda sendiri (PC atau VPS Anda), bukan di komputer orang lain.</li>
          <li>Ketikan dan gambar layar dikirim lewat koneksi terenkripsi (HTTPS) dan langsung diteruskan; Asiko <b>tidak menyimpan</b> kata sandi, kode verifikasi, maupun gambar layar.</li>
          <li>{azkaMode ? 'Yang dicatat Asiko hanya username TikTok supaya tahu akun mana yang siap posting. Kata sandi dan sesi login tetap di Chrome connector.' : 'Yang dicatat Asiko hanya nama akun (username TikTok / email Flow) supaya tahu akun mana yang siap. Kata sandi dan sesi login tetap di Chrome connector.'}</li>
          <li>Hanya admin akun Asiko ini yang bisa membuka layar ini. Saran: aktifkan verifikasi 2 langkah di TikTok dan Google.</li>
        </ul>
      </details>

      <div className="screen-tools">
        <button type="button" className="btn btn-primary btn-small" disabled={!!busy} onClick={() => void send({ type: 'open_chrome' })}>{azkaMode ? 'Buka Chrome connector' : 'Buka Chrome/Flow'}</button>
        {!azkaMode && guide !== 'tiktok' && <>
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
        {controlling && <button type="button" className="btn btn-dark btn-small" onClick={() => void send({ type: 'release' })}>Selesai</button>}
      </div>

      {!!frame?.tabs.length && <div className="screen-tabs" role="tablist" aria-label="Tab Chrome">
        {frame.tabs.map(tab => <span key={tab.id} className="screen-tab" data-active={tab.id === frame.tabId}>
          <button type="button" role="tab" aria-selected={tab.id === frame.tabId} disabled={!!busy} title={tab.url} onClick={() => void send({ type: 'tab', tabId: tab.id })}>
            {tab.title || host(tab.url) || 'Tab'}<small>{host(tab.url)}</small></button>
          {frame.tabs.length > 1 && !busy && <button type="button" aria-label={'Tutup ' + (tab.title || 'tab')} onClick={() => { if (confirm('Tutup tab ini?')) void send({ type: 'close', tabId: tab.id }); }}><X size={13}/></button>}
        </span>)}
      </div>}

      <div className="screen-view" tabIndex={0} onKeyDown={onKey} onPaste={event => { const text = event.clipboardData.getData('text').slice(0, 200); if (text) { event.preventDefault(); flush(); void send({ type: 'text', text }); } }}
        aria-label="Layar Chrome connector. Klik untuk mengendalikan, lalu ketik langsung.">
        {frame?.image
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={'data:image/jpeg;base64,' + frame.image} alt={'Layar ' + (current?.title ?? 'Chrome')} width={frame.width} height={frame.height} onClick={onClick} onWheel={onWheel} draggable={false} data-busy={!!busy}/>
          : <div className="screen-empty"><p>{frame ? frame.note ?? 'Tidak ada gambar dari tab ini.' : 'Menunggu gambar pertama…'}</p>
              <button type="button" className="btn btn-primary btn-small" disabled={!!busy} onClick={() => void send({ type: 'open_chrome' })}>{azkaMode ? 'Buka Chrome connector' : 'Buka Chrome/Flow'}</button></div>}
      </div>

      <div className="screen-type">
        <input type={secret ? 'password' : 'text'} value={typed} onChange={event => setTyped(event.target.value)} maxLength={200} placeholder="Ketik di sini lalu Kirim" disabled={!!busy}
          autoComplete={secret ? 'new-password' : 'off'} autoCapitalize="off" spellCheck={false} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); sendTyped(); } }}/>
        <label className="screen-check"><input type="checkbox" checked={secret} onChange={event => setSecret(event.target.checked)}/> Sembunyikan</label>
        <label className="screen-check"><input type="checkbox" checked={enterAfter} onChange={event => setEnterAfter(event.target.checked)}/> lalu Enter</label>
        <button type="button" className="btn btn-dark btn-small" disabled={!!busy} onClick={sendTyped}>Kirim</button>
        {(['Backspace', 'Tab', 'Escape'] as const).map(key => <button key={key} type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={() => void send({ type: 'key', key })}>{key === 'Escape' ? 'Esc' : key}</button>)}
      </div>

      {!azkaMode && !guide && <details className="work-card screen-help" open={!controlling}>
        <summary>Cara menambah akun Flow di mesin ini</summary>
        <ol>
          <li>Pastikan mesin tidak sedang sibuk (tulisan di atas tidak menyebut “sibuk”).</li>
          <li>Tekan <b>Tambah akun Google (Flow)</b>. Halaman login Google tampil di gambar di bawah (tetap di halaman Asiko ini).</li>
          <li>Klik kolom email pada gambar, ketik emailnya (di komputer: ketik langsung; di HP: pakai kolom “Ketik di sini”), lalu lanjut ke kata sandi dan verifikasi.</li>
          <li>Setelah kembali ke Flow, tekan <b>Pindai akun Flow</b>. Akun baru muncul di popup status beserta kreditnya.</li>
          <li>Tekan <b>Selesai</b> agar connector kembali merender dan memposting.</li>
        </ol>
              </details>}
    </>}
  </div>;
}
