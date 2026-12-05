'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, Download, Monitor, Power, X } from 'lucide-react';
import { disablePush, enablePush, pushState, sendTestPush, standalone, type PushState } from '@/lib/push-client';
import type { Blocker } from '@/lib/production-health';
import { failCode } from '@/lib/fail-code';

export type QueueItem = { draftId: string; scheduledAt: string; state: 'queued' | 'rendering' | 'ready' | 'posting' | 'posted' | 'post_failed' | 'failed' | 'not_queued'; reason: string | null; retry?: boolean; detail?: string; title?: string; profileId?: string };
export type FlowStatus = {
  code?: string; online?: boolean;
  production?: { requiresPcOn: boolean; message: string };
  sessions?: unknown[];
  worker?: { running: boolean; configured: boolean; renderer: boolean; busy: boolean; posting?: boolean; lastError: string | null; handled?: number; failed?: number; posted?: number };
  profiles?: { id: string; status: string; credits: number | null; account?: string | null; accounts?: FlowAccount[] }[];
  queue?: QueueItem[];
  lastReportAt?: number | null;
  machines?: { machine: string; profiles: number; renderer: boolean; busy: boolean; screen?: boolean }[];
  autopilot?: { lastRun: number | null; created: number; lastCreatedAt: number | null; problems: Record<string, string> };
  // What stops production now (lib/production-health), worked out by the server.
  health?: Blocker[];
};
const autopilotProblems: Record<string, string> = {
  no_products: 'belum ada produk aktif di profil ini (menu Produk)', no_business_profile: 'akun TikTok ini belum terhubung ke profil bisnis',
  quota_full: 'kuota konten penuh; hapus konten lama yang sudah tayang',
};
export type FlowAccount = { authUser?: number; account?: string; credits?: number | null; problem?: string; gate?: string; refresh?: string | null; refreshKind?: string | null; refreshAt?: string | null };
export type PcState = 'wait' | 'off' | 'warn' | 'busy' | 'ok';

const failNames: Record<string, string> = {
  no_profile: 'tidak ada akun Flow yang siap dengan kredit cukup', flow_not_ready: 'Flow belum siap (login atau proyek)',
  insufficient_credits: 'kredit Flow kurang', flow_policy_refused: 'Flow menolak isi video', flow_render_timeout: 'render terlalu lama',
  creator_unavailable: 'TikTok belum mengizinkan posting', invalid_caption: 'caption kosong atau terlalu panjang',
  pilot_not_configured: 'renderer Flow belum diatur di PC', draft_not_scheduled: 'jadwalnya dihapus',
  render_interrupted: 'render terputus (PC mati atau connector dinyalakan ulang saat merender)',
  not_ready_to_render: 'connector belum bisa merender (pilot Flow atau jendela Flow belum diatur)',
  flow_unreachable: 'Chrome Flow tidak menjawab sebelum render dimulai (kredit belum terpakai, dicoba lagi otomatis)',
  delivery_pending: 'video sudah jadi tapi server belum bisa menerimanya; connector menyimpan klipnya dan mengirim ulang sendiri',
  delivery_expired: 'video jadi tapi server tidak bisa dihubungi selama 3 hari; klip asli ada di folder output Flow',
};
// A failure as the owner reads it: known codes by name, a raw tool error (JSON from the pilot) unwrapped.
export function failName(reason: string | null | undefined) {
  const code = failCode(reason);
  return failNames[code] ?? (code || 'render gagal');
}
// Why a post through the connector's Chrome window (TikTok Studio) stopped.
const postNames: Record<string, string> = {
  tiktok_login_required: 'TikTok minta login ulang di jendela Chrome connector', captcha: 'TikTok menampilkan captcha; selesaikan lewat VNC',
  captcha_after_post: 'captcha muncul setelah Post; periksa akun dulu', product_link_unavailable: 'akun ini belum bisa menautkan produk (tombol Add link tidak ada)',
  product_not_found: 'produk tidak ditemukan di etalase akun', product_not_attached: 'produk gagal ditautkan', rate_limited: 'TikTok membatasi posting (terlalu sering)',
  publication_uncertain: 'Post sudah ditekan tapi konfirmasi tidak terbaca; periksa akun dulu', browser_post_interrupted: 'posting terputus (connector dinyalakan ulang); periksa akun dulu',
  caption_not_set: 'caption tidak masuk', post_button_disabled: 'tombol Post tidak aktif', video_unavailable: 'video tidak bisa diunduh dari server',
  qc_failed: 'ditahan cek visual (karakter tidak konsisten); tonton dulu',
  post_status_unknown: 'TikTok tidak memberi kabar hasil posting selama 3 jam; periksa akun dulu', shop_post_failed: 'TikTok Shop menolak posting',
  cart_unavailable: 'ditahan: ID produk TikTok Shop tidak ditemukan, keranjang kuning tidak bisa dipasang. Isi ID di Produk lalu coba posting lagi',
  shop_creator_disconnected: 'ditahan: akun TikTok Shop profil ini tidak tersambung, keranjang kuning tidak bisa dipasang',
  tiktok_window_missing: 'jendela Chrome akun ini tidak menyala', chrome_unreachable: 'Chrome connector tidak menjawab', cdp_unreachable: 'Chrome connector tidak menjawab',
};
const postName = (code: string | null) => !code ? 'gagal' : postNames[code] ?? (code.startsWith('ui_changed_') ? 'halaman TikTok berubah (' + code.slice(11) + ')' : code);
const waitNames: Record<string, string> = {
  no_tiktok: 'belum ada akun TikTok untuk konten ini', tiktok_disconnected: 'akun TikTok konten ini sudah tidak tersambung', no_production: 'produksi akun TikTok ini belum diatur',
  production_off: 'produksi otomatis akun ini dimatikan', waiting_scheduler: 'masuk antrean sebentar lagi',
};

const problemNames: Record<string, string> = {
  account_not_in_window: 'tidak login di jendela Flow connector', account_mismatch: 'jendela membuka akun lain',
  flow_not_ready: 'belum login atau belum ada proyek', account_age_restricted: 'perlu verifikasi umur di Google',
};
// The viewer's own Indonesian zone name (WIB, WITA, WIT), from the browser's time zone.
function zoneName(timeZone: string) {
  if (['Asia/Jakarta', 'Asia/Pontianak'].includes(timeZone)) return 'WIB';
  if (timeZone === 'Asia/Makassar') return 'WITA';
  if (timeZone === 'Asia/Jayapura') return 'WIT';
  return new Intl.DateTimeFormat('id-ID', { timeZoneName: 'short' }).formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value ?? '';
}
const clock24 = (text: string) => text.replace(/(\d{1,2}):(\d{2})\s?(AM|PM)/i, (_, h, m, ap) => `${String((Number(h) % 12) + (/pm/i.test(ap) ? 12 : 0)).padStart(2, '0')}:${m}`);
// When Flow refills an account, in the viewer's time zone on a 24-hour clock, e.g. "reset harian 11:21 WIB".
export function resetText(item: FlowAccount, now = new Date()) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = item.refreshAt ? new Date(item.refreshAt) : undefined;
  if (at && !Number.isNaN(at.getTime())) {
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(at);
    if (item.refreshKind !== 'date') return `reset harian ${time} ${zoneName(timeZone)}`;
    const sameDay = (a: Date, b: Date) => a.toLocaleDateString('en-CA', { timeZone }) === b.toLocaleDateString('en-CA', { timeZone });
    const tomorrow = new Date(now.getTime() + 86_400_000);
    const day = sameDay(at, now) ? 'hari ini' : sameDay(at, tomorrow) ? 'besok' : at.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone });
    return `reset ${day} ${time} ${zoneName(timeZone)}`;
  }
  // An older connector sends only Flow's own words: shown on a 24-hour clock in the PC's time.
  if (!item.refresh) return '';
  return (item.refreshKind === 'date' ? 'reset ' : 'reset harian ') + clock24(item.refresh);
}

// Every Google account the connector found in its Flow windows, with its balance and what is wrong with it, if anything.
export function flowAccountsOf(status: FlowStatus | undefined) {
  return (status?.profiles ?? []).flatMap(profile => {
    // A window nobody is signed in to yet still shows, so it is clear a sign-in is waiting there.
    if (!profile.accounts?.length && !profile.account && profile.status === 'NEEDS_LOGIN')
      return [{ window: profile.id, account: profile.id, credits: null, active: false, reset: '', note: 'perlu login Google di jendela Chrome (VNC)' }];
    const list = profile.accounts?.length ? profile.accounts : profile.account ? [{ account: profile.account, credits: profile.credits }] : [];
    return list.map((item: FlowAccount) => ({ window: profile.id, account: item.account ?? profile.id, credits: typeof item.credits === 'number' ? item.credits : null,
      // When Flow refills this account, as Flow's own panel says it ("daily at 11:21" or a date once it ran out).
      reset: resetText(item),
      active: item.account === profile.account, note: item.gate === 'AGE_RESTRICTED' ? problemNames.account_age_restricted : item.problem ? (problemNames[item.problem] ?? item.problem) : '' }));
  });
}

export function pcStateOf(status: FlowStatus | undefined): PcState {
  if (!status) return 'wait';
  if (status.code === 'flow_host_unavailable') return 'off';
  const worker = status.worker;
  if (worker?.busy) return 'busy';
  if (worker && (!worker.running || !worker.configured || !worker.renderer)) return 'warn';
  if (status.profiles && !status.profiles.some(item => item.status === 'READY')) return 'warn';
  return 'ok';
}
const chipText: Record<PcState, string> = { wait: 'Memeriksa PC…', off: 'Connector mati', warn: 'Flow belum siap', busy: 'Merender video', ok: 'PC siap' };

// A short label for one upcoming video: made, being made, waiting for the PC, or why it is not queued.
// The soonest moment any Flow account refills, as "07:52 WIB" (today) or "besok 07:52 WIB", in the viewer's zone.
export function nextRefill(status: FlowStatus | undefined, now = new Date()) {
  const times = (status?.profiles ?? []).flatMap(profile => profile.accounts ?? []).map(item => Date.parse(item.refreshAt ?? ''))
    .filter(time => Number.isFinite(time) && time > now.getTime()).sort((a, b) => a - b);
  if (!times.length) return '';
  const at = new Date(times[0]);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(at);
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone });
  return `${day(at) === day(now) ? '' : 'besok '}${time} ${zoneName(timeZone)}`.trim();
}

// Failures before Flow spent anything are retried by themselves: shown as waiting, not as an error.
const waitingFor: Record<string, string> = { no_profile: 'Menunggu kredit Flow', insufficient_credits: 'Menunggu kredit Flow', flow_not_ready: 'Menunggu Flow siap (login/proyek)',
  flow_unreachable: 'Menunggu Chrome Flow menjawab (dicoba lagi otomatis)' };
export function queueLabel(item: QueueItem | undefined, pc: PcState, refill = '') {
  if (!item) return undefined;
  if (item.state === 'failed' && !item.retry && waitingFor[failCode(item.reason)]) {
    const credits = failCode(item.reason) !== 'flow_not_ready';
    return { tone: 'warn', text: waitingFor[failCode(item.reason)] + (credits && refill ? ` · terisi ulang ${refill}` : '') };
  }
  if (item.state === 'posted') return { tone: 'ok', text: 'Sudah diposting' };
  if (item.state === 'posting') return { tone: 'busy', text: 'Sedang diposting' };
  if (item.state === 'post_failed' && item.reason === 'qc_failed') return { tone: 'warn', text: 'Ditahan cek visual' + (item.detail ? ': ' + item.detail : '') + ' · tonton lalu setujui' };
  if (item.state === 'post_failed') return { tone: 'bad', text: 'Posting berhenti: ' + postName(item.reason) };
  if (item.state === 'ready' && item.reason) return { tone: 'warn', text: 'Posting diulang sebentar lagi: ' + postName(item.reason) };
  if (item.state === 'ready') return { tone: 'ok', text: 'Video siap' };
  if (item.state === 'rendering') return { tone: 'busy', text: 'Sedang dirender' };
  // Rendering starts 12 hours before the post (server: RENDER_AHEAD_MS); until then the video simply waits its turn.
  const renderFrom = Date.parse(item.scheduledAt) - 12 * 3_600_000;
  if (item.state === 'queued' && renderFrom > Date.now()) return { tone: 'ok', text: 'Dirender mulai ' + new Date(renderFrom).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB' };
  if (item.state === 'queued') return pc === 'off' ? { tone: 'bad', text: 'Menunggu connector menyala' } : pc === 'warn' ? { tone: 'warn', text: 'Menunggu Flow siap' } : { tone: 'warn', text: 'Antre render' };
  if (item.state === 'failed') return { tone: 'bad', text: 'Gagal: ' + failName(item.reason) + (item.retry ? ' · menunggu “Coba lagi”' : '') };
  return { tone: 'warn', text: 'Belum diproduksi: ' + (waitNames[item.reason ?? ''] ?? 'menunggu') };
}

// "Nyalakan connector" starts the connector on THIS Windows PC (an asiko-connector:// link set up by the installer).
// From a phone or another computer that link does nothing, so the owner is told what to switch on instead.
export function useWindowsPc() {
  const [windows, setWindows] = useState(false);
  useEffect(() => setWindows(/Windows/i.test(navigator.userAgent) && !/Mobile|Android|iPhone/i.test(navigator.userAgent)), []);
  return windows;
}
export function ConnectorStart({ onStart, className = 'btn btn-primary btn-small' }: { onStart?: () => void; className?: string }) {
  const windows = useWindowsPc();
  if (!windows) return <p className="compact-help">Nyalakan komputer yang terpasang Asiko Connector (PC Windows atau VPS). Bila PC menyala tapi connector belum jalan, buka Asiko di PC itu lalu tekan <b>Nyalakan connector</b>. Dari HP connector tidak bisa dinyalakan.</p>;
  return <a className={className} href="asiko-connector://start" onClick={onStart}><Power size={16}/> Nyalakan connector</a>;
}

// Briefs that will never be produced as they are, but can be moved onto the profile's TikTok account with one click.
export const fixable = (item: QueueItem) => item.state === 'not_queued' && ['tiktok_disconnected', 'no_production', 'no_tiktok'].includes(item.reason ?? '');
export async function fixQueued(draftIds: string[]) {
  for (const draftId of draftIds) {
    const response = await fetch('/api/production/schedule', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ draftId }) });
    if (!response.ok) { const value = await response.json().catch(() => ({})); throw new Error(value?.code ?? 'fix_failed'); }
  }
  // The stored workspace changed on the server: load it fresh.
  location.reload();
}

// Explains what the PC/connector is doing and, when it is off, starts it with one click (the asiko-connector: link
// the installer registers on the PC). First time on a PC: "Pasang connector" downloads the one-file installer.
export function PcStatus({ status, titles, onStart }: { status: FlowStatus | undefined; titles: Record<string, string>; onStart: () => void }) {
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [install, setInstall] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const state = pcStateOf(status);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  useEffect(() => { if (state === 'ok' || state === 'busy') setStarted(false); }, [state]);
  // A notification ("Video ditahan", "Posting berhenti") opens the dashboard with ?pc=1: show this popup right away.
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.get('pc') !== '1') return;
    setOpen(true);
    url.searchParams.delete('pc');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }, []);

  const waiting = (status?.queue ?? []).filter(item => item.state !== 'ready' && item.state !== 'posted');
  const stopped = (status?.queue ?? []).filter(item => item.state === 'post_failed');
  // Videos held by the visual check wait for the owner: the chip says so until they are watched and approved.
  const heldCount = stopped.filter(item => item.reason === 'qc_failed').length;
  const worker = status?.worker;
  const heading = state === 'off' ? 'Connector belum menyala'
    : state === 'warn' ? (worker && !worker.configured ? 'Connector belum tersambung ke Asiko' : worker && !worker.renderer ? 'Renderer Flow belum diatur' : 'Google Flow belum siap')
    : state === 'busy' ? (worker?.posting ? 'Connector sedang memposting ke TikTok' : 'Connector sedang membuat video') : state === 'ok' ? 'PC dan Google Flow siap' : 'Memeriksa PC…';
  const text = state === 'off' ? 'Video hanya dibuat dan diposting selama Asiko Connector menyala (di PC Windows atau VPS).'
    : state === 'warn' ? (worker && !worker.configured ? 'Pasang ulang connector di PC ini agar tersambung ke akun Asiko Anda.' : 'Tekan “Lihat layar”, login Google di jendela Flow, lalu buka satu proyek Flow.')
    : state === 'busy' ? (worker?.posting ? 'Video diunggah lewat TikTok Studio di jendela Chrome connector. Jangan klik apa pun di jendela itu sampai selesai.' : 'Biarkan PC menyala dan jangan klik apa pun di jendela Flow sampai selesai.')
    : 'Video terjadwal dibuat otomatis begitu masuk antrean, lalu diposting pada jamnya.';
  const start = () => { setStarted(true); onStart(); };

  return <div className="account-menu pc-menu" ref={box}>
    <button type="button" className="status-chip" data-state={state} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)}
      title={worker?.posting ? 'Memposting ke TikTok' : chipText[state]}><i/><span>{worker?.posting ? 'Memposting ke TikTok' : chipText[state]}</span>
      {heldCount > 0 && <b className="chip-badge" title={heldCount + ' video menunggu persetujuan'}>{heldCount}</b>}</button>
    {open && <div className="account-pop pc-pop" role="dialog" aria-label="Status PC dan connector">
      <button type="button" className="account-close" aria-label="Tutup" onClick={() => setOpen(false)}><X size={18}/></button>
      <p className="pc-pop-title" data-state={state}><i/>{heading}</p>
      <p className="compact-help">{text}</p>
      {worker?.lastError && state !== 'off' && <p className="compact-help pc-pop-error">Kendala terakhir: {worker.lastError.startsWith('posting: ') ? 'posting TikTok: ' + postName(worker.lastError.slice(9)) : failName(worker.lastError)}</p>}

      {(state === 'off' || state === 'warn') && <>
        <ConnectorStart className="btn btn-primary pc-pop-start" onStart={start}/>
        {started && <p className="compact-help">Bila browser bertanya “Buka Asiko Connector?”, pilih <b>Buka</b>. Status berubah dalam ±30 detik. Tidak terjadi apa-apa? Connector belum terpasang di PC ini: pasang dulu di bawah.</p>}
        <button type="button" className="text-link pc-pop-more" onClick={() => setInstall(value => !value)}>{install ? 'Tutup cara pasang' : 'Belum pernah memasang connector?'}</button>
        {install && <div className="pc-install">
          <WindowsInstall label="Unduh pemasang (sekali saja)"/>
          <ol>
            <li>Buka file <b>Pasang-Asiko-Connector.cmd</b> yang terunduh. Bila Chrome bertanya, pilih <b>Simpan</b>.</li>
            <li>Bila muncul “Windows melindungi PC Anda”, klik <b>Info selengkapnya</b> → <b>Tetap jalankan</b>.</li>
            <li>Tunggu sampai tertulis <b>Selesai</b>. Sesudah itu connector menyala sendiri setiap PC dinyalakan, dan tombol di atas bisa dipakai.</li>
          </ol>
          <VpsInstall/>
        </div>}
      </>}

      {(status?.machines?.length ?? 0) > 1 && <div className="pc-pop-list"><b>Mesin connector</b>
        {status!.machines!.map(item => <p key={item.machine}><span>{item.machine}</span><small data-tone={item.renderer && item.profiles ? (item.busy ? 'busy' : 'ok') : 'bad'}>{item.busy ? 'merender' : item.renderer && item.profiles ? 'siap merender' : 'belum bisa merender'} · {item.profiles} jendela Flow</small></p>)}
      </div>}
      {/* The connector's Chrome window, live: a render's progress, and signing in to another Flow account there. */}
      {(status?.machines ?? []).some(item => item.screen) && <div className="pc-pop-screens">
        {status!.machines!.filter(item => item.screen).map(item => <Link key={item.machine} href={'/dashboard/layar?machine=' + encodeURIComponent(item.machine)} className="btn btn-outline btn-small" onClick={() => setOpen(false)}>
          <Monitor size={15}/> {item.busy ? 'Lihat progres render' : 'Lihat layar (login Flow / TikTok)'}{(status?.machines?.length ?? 0) > 1 ? ' · ' + item.machine : ''}</Link>)}
      </div>}
      {status?.autopilot?.lastRun && <div className="pc-pop-list"><b>Autopilot</b>
        <p><span>{status.autopilot.lastCreatedAt ? 'Terakhir menulis konten ' + new Date(status.autopilot.lastCreatedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' }) + ' WIB' : 'Belum ada konten baru yang perlu ditulis'}</span><small>{status.autopilot.created} konten sejak server menyala</small></p>
        {Object.values(status.autopilot.problems ?? {}).map(code => <p key={code}><span>Tertahan</span><small data-tone="bad">{autopilotProblems[code] ?? code}</small></p>)}
      </div>}
      {flowAccountsOf(status).length > 0 && <div className="pc-pop-list"><b>Akun Flow (terdeteksi otomatis)</b>
        {flowAccountsOf(status).map(item => <p key={item.window + item.account}><span>{item.account}</span><small data-tone={item.note ? 'bad' : undefined}>{item.window.includes('/') ? item.window.split('/')[0] + ' · ' : ''}{item.note || (item.credits !== null ? item.credits + ' kredit' : 'kredit belum terbaca')}{item.reset ? ' · ' + item.reset : ''}{item.active ? ' · aktif' : ''}</small></p>)}
      </div>}
      {waiting.some(fixable) && <FixButton ids={waiting.filter(fixable).map(item => item.draftId)}/>}
      {waiting.filter(item => item.retry).slice(0, 3).map(item => <RetryButton key={item.draftId} id={item.draftId} title={titles[item.draftId] ?? item.title ?? 'video'}/>)}
      {heldCount > 0 && <p className="pc-pop-title pc-held-title" data-state="warn"><i/>{heldCount} video menunggu persetujuan Anda</p>}
      {stopped.filter(item => item.reason === 'qc_failed').slice(0, 3).map(item => <div key={'held-' + item.draftId} className="pc-held">
        <a className="text-link" href={'/api/integrations/tiktok/schedule?preview=' + encodeURIComponent(item.draftId)} target="_blank" rel="noreferrer">Tonton video: {titles[item.draftId] ?? item.title ?? 'video'}</a>
        {item.detail && <p className="compact-help">{item.detail}</p>}
        <RetryButton id={item.draftId} title={titles[item.draftId] ?? item.title ?? 'video'} approve/>
      </div>)}
      {stopped.filter(item => item.reason !== 'qc_failed').slice(0, 3).map(item => <RetryButton key={'post-' + item.draftId} id={item.draftId} title={titles[item.draftId] ?? item.title ?? 'video'} post/>)}
      {waiting.length > 0 && <div className="pc-pop-list"><b>Video berikutnya</b>
        {waiting.slice(0, 4).map(item => { const label = queueLabel(item, state, nextRefill(status))!; return <p key={item.draftId}><span>{titles[item.draftId] ?? item.title ?? 'Video'}</span><small data-tone={label.tone}>{new Date(item.scheduledAt).toLocaleString('id-ID', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} · {label.text}</small></p>; })}
      </div>}
      {/* Installing on another PC or a VPS is possible in every state, also while this connector is busy. */}
      {state !== 'off' && state !== 'warn' && <details className="pc-more"><summary>Pasang connector di PC lain atau VPS</summary>
        <WindowsInstall label="Unduh pemasang Windows"/>
        <VpsInstall/>
      </details>}
      <PushSetup/>
      <Link href="/dashboard/review" className="text-link" onClick={() => setOpen(false)}>Buka CCTV Office</Link>
    </div>}
  </div>;
}

// Push notifications on this device, and installing Asiko as an app. A held video, a stopped post and a PC that is
// off before a video is due are sent to every device switched on here.
let installPrompt: (Event & { prompt: () => Promise<void> }) | undefined;
if (typeof window !== 'undefined') window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event as typeof installPrompt; });
const pushText: Record<PushState, string> = {
  on: 'Notifikasi aktif di perangkat ini.', off: 'Notifikasi belum aktif di perangkat ini.',
  denied: 'Notifikasi diblokir browser. Izinkan lewat ikon gembok di samping alamat situs (atau Pengaturan → Notifikasi), lalu muat ulang.',
  install_first: 'Di iPhone/iPad: ketuk Bagikan → Tambahkan ke Layar Utama, buka Asiko dari ikon itu, lalu aktifkan notifikasi di sana.',
  unsupported: 'Browser ini tidak mendukung notifikasi push. Pakai Chrome (Android/PC) atau aplikasi Asiko di Layar Utama (iPhone).',
  no_server: 'Server belum siap mengirim notifikasi. Coba lagi sebentar lagi.',
};
export function PushSetup() {
  const [state, setState] = useState<PushState | 'wait'>('wait');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [installable, setInstallable] = useState(false);
  useEffect(() => {
    void pushState().then(setState).catch(() => setState('unsupported'));
    setInstallable(!!installPrompt && !standalone());
    const ready = () => setInstallable(!standalone());
    window.addEventListener('beforeinstallprompt', ready);
    return () => window.removeEventListener('beforeinstallprompt', ready);
  }, []);
  const act = (work: () => Promise<PushState | void>) => { setBusy(true); setNote(''); void work().then(next => { if (next) setState(next); })
    .catch(error => setNote(error instanceof Error && error.message === 'push_service_timeout' ? 'Browser tidak bisa menghubungi layanan notifikasinya. Cek koneksi internet, lalu coba lagi.' : 'Belum berhasil, coba lagi.')).finally(() => setBusy(false)); };
  if (state === 'wait') return null;
  return <div className="pc-push"><b>{state === 'on' ? <Bell size={15}/> : <BellOff size={15}/>} Notifikasi HP &amp; PC</b>
    <p className="compact-help">{pushText[state]}{state === 'on' ? ' Anda dikabari saat video ditahan cek visual (diingatkan tiap 6 jam), posting gagal, atau PC mati menjelang jadwal.' : ''}</p>
    <div className="pc-push-actions">
      {(state === 'off' || state === 'no_server') && <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => act(enablePush)}>{busy ? 'Mengaktifkan…' : 'Aktifkan notifikasi'}</button>}
      {state === 'on' && <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={() => act(async () => { setNote((await sendTestPush()) ? 'Tes terkirim. Notifikasi muncul dalam beberapa detik.' : 'Tes belum terkirim.'); })}>Kirim tes</button>}
      {state === 'on' && <button type="button" className="text-link" disabled={busy} onClick={() => act(async () => { await disablePush(); return 'off'; })}>Matikan di perangkat ini</button>}
      {installable && <button type="button" className="btn btn-outline btn-small" onClick={() => { void installPrompt?.prompt(); installPrompt = undefined; setInstallable(false); }}><Download size={15}/> Pasang aplikasi Asiko</button>}
    </div>
    {note && <p className="compact-help">{note}</p>}
  </div>;
}

export function FixButton({ ids }: { ids: string[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <>
    <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => { setBusy(true); setError(''); fixQueued(ids).catch(problem => { setBusy(false); setError(problem instanceof Error ? problem.message : 'gagal'); }); }}>
      {busy ? 'Memperbaiki…' : `Perbaiki ${ids.length} video: pakai akun TikTok profil ini`}</button>
    {error && <p className="compact-help pc-pop-error">Belum berhasil ({error}). Coba lagi.</p>}
  </>;
}

// A render that failed after Flow charged credits is only tried again on request, since a retry costs credits again.
// `post`: the video is made, only its post stopped; posting it again costs no credits, but it may already be on
// TikTok when the post stopped after "Post" was pressed, so the owner checks the account first.
// `approve`: a culinary review held by its visual check (karakter berubah) is posted once the owner watched it.
export function RetryButton({ id, title, post = false, approve = false }: { id: string; title: string; post?: boolean; approve?: boolean }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  async function retry() {
    if (!confirm(approve ? `Posting "${title}"? Pastikan videonya sudah Anda tonton dan layak tayang.` : post ? `Posting ulang "${title}" sekarang? Pastikan video ini belum muncul di akun TikTok, supaya tidak tayang dua kali.` : `Render ulang "${title}"? Ini memakai kredit Flow lagi.`)) return;
    setState('busy');
    const response = await fetch('/api/production/schedule', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(approve ? { draftId: id, approvePost: true } : post ? { draftId: id, retryPost: true } : { draftId: id, retry: true }) }).catch(() => undefined);
    setState(response?.ok ? 'done' : 'error');
  }
  return <button type="button" className="btn btn-outline btn-small" disabled={state === 'busy' || state === 'done'} onClick={retry}>
    {state === 'done' ? (post || approve ? 'Diposting sebentar lagi' : 'Masuk antrean lagi') : state === 'busy' ? 'Memproses…' : state === 'error' ? 'Gagal, coba lagi' : approve ? 'Setujui & posting' : `${post ? 'Coba posting lagi' : 'Coba lagi'}: ${title}`}</button>;
}

// "Pasang di VPS (Linux)": one command for the VPS terminal, so production runs while the PC is off.
// The Windows installer carries a new connector token, so it is made only by pressing this button (a POST from the
// dashboard), never by opening a link. The browser saves the .cmd file and stays on the page.
function WindowsInstall({ label }: { label: string }) {
  return <form method="post" action="/api/connector/installer?file=windows" className="pc-install-form">
    <button type="submit" className="btn btn-outline"><Download size={16}/> {label}</button>
  </form>;
}

export function VpsInstall() {
  const [command, setCommand] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'copied' | 'error'>('idle');
  async function make() {
    setState('busy');
    const response = await fetch('/api/connector/installer', { method: 'POST' }).catch(() => undefined);
    const value = await response?.json().catch(() => undefined);
    if (!response?.ok || !value?.command) return setState('error');
    setCommand(value.command); setState('idle');
  }
  return <div className="vps-install"><b>Atau pasang di VPS (Linux)</b>
    <p className="compact-help">Produksi tetap jalan walau PC mati. VPS perlu desktop (VNC) dengan Chrome yang sudah login Flow/TikTok.</p>
    {!command ? <button type="button" className="btn btn-outline" disabled={state === 'busy'} onClick={() => void make()}>{state === 'busy' ? 'Membuat…' : state === 'error' ? 'Gagal, coba lagi' : 'Buat perintah pasang VPS'}</button>
      : <><code className="vps-command">{command}</code>
        <button type="button" className="btn btn-outline btn-small" onClick={() => { void navigator.clipboard?.writeText(command); setState('copied'); }}>{state === 'copied' ? 'Tersalin' : 'Salin perintah'}</button>
        <ol><li>Tempel di terminal VPS (SSH) lalu Enter.</li>
          <li>Pakai profil Chrome yang sudah login: tambahkan <code>--chrome-profile /home/ubuntu/.config/google-chrome</code> di akhir perintah.</li>
          <li>Perintah ini berisi kunci connector: jangan dibagikan. Membuat perintah baru membuat kunci lama tidak berlaku setelah 5 kunci baru.</li></ol></>}
  </div>;
}
