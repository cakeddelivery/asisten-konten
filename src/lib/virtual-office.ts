import type { Blocker } from './production-health';

// THE VIRTUAL OFFICE (components/virtual-office.tsx): the six AI team members, each heading one division of the
// production line from idea to TikTok post, and what each one is doing right now, read from the production status
// (/api/flow/status: queue, health, worker, Autopilot). Pure, so it is tested and shared by the 3D scene and the list
// under it. Adapted from the office idea of Hermes3D (MIT, github.com/iamlukethedev/Hermes3D): agents sit and type
// while they work, stand and wander when idle, and show a red ring and a "!" bubble when something blocks them.

export type CrewState = 'working' | 'idle' | 'attention' | 'error' | 'away';
export type Division = { id: string; name: string; division: string; task: string; color: string; blockers: (key: string) => boolean };
export type Crew = { id: string; name: string; division: string; task: string; color: string; state: CrewState; bubble: string; note: string; blockers: Blocker[] };

// In production order: each division hands its work to the next.
export const divisions: Division[] = [
  { id: 'raka', name: 'Raka', division: 'Divisi Riset Tren', task: 'Mencari ide konten dan kata viral bulan ini untuk tiap profil', color: '#F59E0B',
    blockers: key => key.startsWith('autopilot:') },
  { id: 'sari', name: 'Sari', division: 'Divisi Copywriting', task: 'Menulis naskah, caption, dan ajakan sesuai persona dan kategori', color: '#EC4899',
    blockers: key => key === 'drafts-full' },
  { id: 'bima', name: 'Bima', division: 'Divisi Kreatif Visual', task: 'Menyusun prompt video, karakter, dan background untuk Flow', color: '#8B5CF6',
    blockers: key => key.startsWith('scheduler-') || key === 'backup-stale' || key.startsWith('maintenance-failed:') },
  { id: 'dewi', name: 'Dewi', division: 'Divisi Produksi Render', task: 'Merender video di Google Flow lewat PC connector', color: '#FF5A00',
    blockers: key => key.startsWith('signed-out:flow') || ['pc-offline', 'flow-no-credit', 'flow-no-account', 'render-failed', 'worker-error', 'render-late', 'flow-credit-unusable'].some(prefix => key === prefix || key.startsWith(prefix + ':')) },
  { id: 'joko', name: 'Joko', division: 'Divisi Editing & QC', task: 'Menyambung klip, subtitle, backsound, lalu cek visual', color: '#10B981',
    blockers: key => key === 'held' || key.startsWith('held:') },
  { id: 'laras', name: 'Laras', division: 'Divisi Publikasi', task: 'Memposting ke TikTok sesuai jadwal dan memasang keranjang kuning', color: '#0EA5E9',
    blockers: key => ['post-stopped', 'posting-stuck', 'ready-late', 'cart-gap', 'cart-held', 'cart-none'].some(prefix => key === prefix || key.startsWith(prefix + ':')) || key.startsWith('not-queued:') || key.startsWith('shop-expiry:') || key.startsWith('signed-out:tiktok') },
];

type Item = { draftId: string; scheduledAt: string; state: string; reason: string | null; title?: string };
export type OfficeStatus = {
  code?: string;
  azka?: { enabled: boolean; healthy?: boolean; detail?: string; todayScenes?: number; updatedAt?: number };
  queue?: Item[];
  health?: Blocker[];
  autopilot?: { lastRun: number | null; lastCreatedAt: number | null; problems?: Record<string, string> };
};

const short = (text?: string) => (text ?? 'video').replace(/\s+/g, ' ').trim().slice(0, 28) || 'video';
const clock = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
const RECENT = 15 * 60_000;

// What every division is doing now. `undefined` status: still loading, everyone idle.
export function crewOf(status: OfficeStatus | undefined, now = Date.now()): Crew[] {
  if (!status) return divisions.map(division => ({ id: division.id, name: division.name, division: division.division, task: division.task,
    color: division.color, state: 'idle' as const, bubble: 'Memeriksa status…', note: 'Status produksi sedang dimuat.', blockers: [] }));
  const queue = status?.queue ?? [];
  const health = status?.health ?? [];
  const azka = status?.azka?.enabled === true;
  const pcOff = !azka && status?.code === 'flow_host_unavailable';
  const by = (state: string) => queue.filter(item => item.state === state);
  const queued = by('queued'), rendering = by('rendering'), ready = by('ready'), posting = by('posting');
  const upcoming = queue.filter(item => Date.parse(item.scheduledAt) > now && !['posted', 'post_failed', 'failed', 'not_queued'].includes(item.state))
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  const wrote = !!status?.autopilot?.lastCreatedAt && now - status.autopilot.lastCreatedAt < RECENT;
  const waiting = queue.filter(item => item.state === 'not_queued' && item.reason === 'waiting_scheduler');

  const azkaTasks: Record<string, string> = {
    bima: 'Menyusun prompt video, karakter, dan background untuk azka',
    dewi: 'Membuat video lewat azka (render otomatis di server)',
    joko: 'Menyambung klip, subtitle, backsound, lalu cek visual',
  };
  return divisions.map(division => {
    const blockers = health.filter(item => azka && division.id === 'dewi'
      ? item.key === 'azka-lane' || item.key.startsWith('render-failed') || item.key.startsWith('render-late')
      : division.blockers(item.key));
    const urgent = blockers.find(item => item.level === 'urgent');
    const warn = blockers.find(item => item.level === 'warn');
    const base = { id: division.id, name: division.name, division: division.division, task: azka ? (azkaTasks[division.id] ?? division.task) : division.task, color: division.color, blockers };
    if (urgent) return { ...base, state: 'error' as const, bubble: urgent.title, note: urgent.body };
    let work: [CrewState, string, string] | undefined;
    switch (division.id) {
      case 'raka':
        work = wrote ? ['working', 'Ide baru ditemukan', 'Autopilot baru saja menulis konten dari ide dan tren terbaru.']
          : status?.autopilot?.lastRun ? ['idle', 'Memantau tren', 'Autopilot memeriksa jadwal setiap 10 menit dan menulis ide saat slot kosong.']
          : ['idle', 'Menunggu Autopilot', 'Autopilot belum berjalan sejak server menyala.'];
        break;
      case 'sari':
        work = wrote || waiting.length ? ['working', 'Menulis caption', `${waiting.length || 'Beberapa'} konten baru sedang disiapkan.`]
          : ['idle', 'Menunggu brief', 'Tulis briefing atau nyalakan Autopilot agar Sari mulai menulis.'];
        break;
      case 'bima':
        work = queued.length ? ['working', `Menyiapkan ${queued.length} prompt`, `${azka ? 'Antre dibuat azka' : 'Antre render'}: ${queued.slice(0, 3).map(item => short(item.title)).join(', ')}.`]
          : ['idle', 'Antrean prompt kosong', 'Semua video terjadwal sudah punya prompt.'];
        break;
      case 'dewi':
        work = pcOff ? ['away', 'Connector mati', 'Video dibuat selama Asiko Connector (PC atau VPS) menyala. Antrean dilanjutkan otomatis.']
          : rendering.length ? ['working', (azka ? 'Dibuat azka: ' : 'Merender: ') + short(rendering[0].title),
              azka ? `${rendering.length} video sedang dibuat azka.` : `${rendering.length} video sedang dirender di Google Flow.`]
          : azka && queue.some(item => item.state === 'failed')
            ? ['attention', 'Pembuatan azka gagal', 'Ada video yang gagal dibuat azka. Tekan Coba lagi di Beranda bila tombolnya muncul.']
          : !azka && queue.some(item => item.state === 'failed' || (item.reason ?? '').includes('credit') || item.reason === 'no_profile' || item.reason === 'flow_balance_wait')
            ? ['attention', 'Render tertahan kredit Flow', 'Ada video yang belum bisa dirender karena akun Flow siap/kredit belum terbaca. Lihat peringatan di Beranda.']
            : ['idle', azka ? 'Menunggu antrean azka' : 'Menunggu antrean render', azka ? 'Video dibuat azka saat jadwalnya dekat.' : 'Video dirender saat jadwalnya dekat.'];
        break;
      case 'joko':
        work = queue.some(item => (!azka && (item.reason ?? '').startsWith('storyboard_')) || item.reason === 'qc_failed' || item.reason === 'qc_regenerated')
          ? ['working', azka ? 'QC video' : 'QC storyboard/video', 'Hasil video dicek sistem terhadap foto produk sebelum tayang.']
          : ready.length ? ['idle', `${ready.length} video siap`, `Siap tayang: ${ready.slice(0, 3).map(item => short(item.title)).join(', ')}.`]
          : ['idle', azka ? 'Menunggu hasil azka' : 'Menunggu hasil render', 'Video yang selesai dibuat disambung, diberi subtitle, lalu dicek di sini.'];
        break;
      case 'laras':
        work = posting.length ? ['working', 'Memposting: ' + short(posting[0].title), 'Video sedang diunggah ke TikTok.']
          : upcoming[0] ? ['idle', 'Tayang berikutnya ' + clock.format(new Date(upcoming[0].scheduledAt)), `${short(upcoming[0].title)} dijadwalkan ${clock.format(new Date(upcoming[0].scheduledAt))} WIB.`]
          : ['idle', 'Belum ada jadwal', 'Belum ada video terjadwal.'];
        break;
    }
    const [state, bubble, note] = work!;
    if (warn && state !== 'working') return { ...base, state: 'attention' as const, bubble: warn.title, note: warn.body };
    return { ...base, state, bubble, note };
  });
}

// Work that moved from one division to the next between two readings, so the scene can walk the sender over to
// the receiver's desk: a video that started rendering (Bima to Dewi), finished (Dewi to Joko), started posting
// (Joko to Laras), and new content written (Sari to Bima).
export function handoffs(before: OfficeStatus | undefined, after: OfficeStatus | undefined): [string, string][] {
  if (!before?.queue || !after?.queue) return [];
  const states = (status: OfficeStatus) => new Map((status.queue ?? []).map(item => [item.draftId, item.state]));
  const was = states(before);
  const moves: [string, string][] = [];
  for (const item of after.queue) {
    const old = was.get(item.draftId);
    if (old === item.state) continue;
    if (old === undefined) moves.push(['sari', 'bima']);
    else if (item.state === 'rendering') moves.push(['bima', 'dewi']);
    else if (item.state === 'ready') moves.push(['dewi', 'joko']);
    else if (item.state === 'posting') moves.push(['joko', 'laras']);
  }
  // One walk per pair is enough to show it.
  return [...new Map(moves.map(move => [move.join('>'), move])).values()];
}
