'use client';
import { refreshPush } from '@/lib/push-client';
import { RemoteScreen } from './remote-screen';
import { briefFromProduct } from '@/lib/brief-autofill';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, BadgePercent, BarChart3, CalendarDays, ChevronLeft, ChevronRight, Clapperboard, Copy, FileText, House, Images, LayoutGrid, LogOut, Megaphone, MessageCircle, Monitor, Network, Package, Plus, Settings, Sparkles, UserRound, UsersRound, Wallet, type LucideIcon } from 'lucide-react';
import { id } from '@/locales/id';
import { DIALECTS, isKuliner } from '@/lib/food';
import { foodPlan } from '@/lib/food-plan';
import { defaultFlowDuration, durationLabel, flowClipDurations, flowMaxClips, jakartaToUTC, nextRecommendedSlot, personaCTAs, validateBrief, validateSchedule, saveErrorMessage, type Brief, type FlowDuration, flowCreditEstimate } from '@/lib/domain';
import { plans } from '@/lib/plans';
import { Logo, Empty, Modal, Monogram, ThemeToggle } from './ui';
import { ThumbProvider, VideoThumb } from './video-thumb';
import { Pricing } from './pricing';
import { Catalog } from './catalog';
import { FlowPool, TikTokProductionProfile } from './flow-pool';
import { flowCreditSummary } from '@/lib/flow-credit-summary';
import { AccountSlots } from './account-slots';
import { DurationPicker } from './duration-picker';
import { Storyboard } from './storyboard';
import { CharacterPage } from './character';
import { BeginnerWizard } from './beginner-wizard';
import { AdminUsers } from './admin-users';
import { AdminReports } from './admin-reports';
import { BrandingKit } from './branding-kit';
import { GeminiSettings } from './gemini-settings';
import { TrendWords } from './trend-words';
import { captionInBrowser, geminiErrorMessage } from '@/lib/gemini-browser';
import { AccountMenu } from './account-menu';
import { AffiliatePanel } from './affiliate-panel';
import { TikTokShopSettings } from './tiktok-shop-settings';
import { ConnectorStart, FixButton, PcStatus, autoRetryWaitingText, RescheduleButton, RetryButton, StatusIcon, capabilitySummary, fixable, flowAccountsOf, nextRefill, pcStateOf, proofText, ProofLink, queueIconOf, queueLabel, renderProvenanceText, upcomingMetaText, type FlowStatus, type QueueItem } from './pc-status';
import { SubmitButton, SubmitFeedback, busyFeedback, errorFeedback, focusField, okFeedback, type SubmitFeedbackState } from './submit-feedback';
import { BackgroundLibrary } from './background-library';
import { moveBrowserPhotos } from '@/lib/media-client';
import { ProfilesManager } from './profiles-manager';
import { IdeaFinder, type Idea } from './idea-finder';
import { StudioMedia } from './studio-media';
import { editStyle } from '@/lib/edit-style';
import { cleanCaption, contentCaption } from '@/lib/content-caption';
import { catalogLabel, jakartaWeek, type Product } from '@/lib/catalog';

import { merge3 } from '@/lib/workspace-merge';
import { workspaceSchema, safeTarget, type WorkspaceData } from '@/lib/workspace-data';
import { CountUp } from './count-up';
import { UrgentAlerts } from './urgent-alerts';
import { ErrorCleanup } from './error-cleanup';
import { StaleTikTokAccounts } from './stale-tiktok-account';
import { tiktokAccountsForProfile } from '@/lib/tiktok-profile-accounts';
import { azkaStatusView } from '@/lib/azka-status-view';

export type Viewer = { id: string; role: 'super_admin' | 'user'; plan: 'FREE'|'BASIC'|'PRO'|'BUSINESS'; username: string; fullName: string;
  email: string; whatsapp: string; planUntil: number | null; planSource: 'free' | 'paid' | 'gift' };
type Draft = { id: string; brief: Brief; caption: string; scheduledAt?: string; tiktokAccountId?: string; direction?: {lines: string[]; product_notes: string}; product?: Product; automatedAt?: number; trend?: boolean; qualityOverride?: boolean };
type Profile = { name: string; persona: string; category: string; address: string; hours: string; voice?: string; characterName?: string; characterMode?: 'faceless' | 'hands' | 'model'; characterLock?: string; dialect?: string };
type Demo = { profile: Profile; drafts: Draft[]; plan?: 'FREE'|'BASIC'|'PRO'|'BUSINESS'; affiliate?: string; products?: Product[]; flowAccounts?: WorkspaceData['flowAccounts']; production?: WorkspaceData['production']; productionProfiles?: WorkspaceData['productionProfiles']; profiles?: WorkspaceData['profiles']; activeProfileId?: string };
// voice: who speaks in this account's videos (the character). Stored with the profile, so every draft follows it.
const initial: Demo = {profile: {name: 'Toko saya', persona: 'SELLER', category: 'Kuliner', address: '', hours: '', voice: 'female', dialect: ''}, drafts: []};
const labels: Record<string,string> = { AFFILIATOR: 'Affiliator', SELLER: 'Seller', SERVICE: 'Bisnis jasa', UMKM_OFFLINE: 'UMKM offline' };
type NavItem = { href: string; label: string; short?: string; hint: string; icon: LucideIcon };
// Every page is in the desktop sidebar. On a phone the five most used sit in the bottom bar and the rest in Lainnya.
const navItems: Record<string, NavItem> = {
  overview: { href: '/dashboard', label: 'Beranda', hint: 'Ringkasan hari ini', icon: House },
  brief: { href: '/dashboard/brief', label: 'Buat briefing', short: 'Buat', hint: 'Satu brief jadi video', icon: Plus },
  review: { href: '/dashboard/review', label: 'CCTV Office', short: 'CCTV', hint: 'Pantau tim AI, antrean render, dan hasil video', icon: Clapperboard },
  content: { href: '/dashboard/content', label: 'Draft & caption', hint: 'Tinjau naskah dan caption', icon: FileText },
  schedule: { href: '/dashboard/schedule', label: 'Jadwal', hint: 'Kalender posting', icon: CalendarDays },
  catalog: { href: '/dashboard/catalog', label: 'Produk', hint: 'Katalog dan foto referensi', icon: Package },
  affiliate: { href: '/dashboard/affiliate', label: 'Affiliate', hint: 'Kode referral dan komisi', icon: BadgePercent },
  billing: { href: '/dashboard/billing', label: 'Paket & tagihan', hint: 'Paket langganan Anda', icon: Wallet },
  visual: { href: '/dashboard/visual', label: 'Background konten', short: 'Background', hint: 'Latar video per profil', icon: Images },
  office: { href: '/dashboard/office', label: 'Virtual office', hint: 'Tim agent AI bekerja', icon: Network },
  character: { href: '/dashboard/character', label: 'Karakter', hint: 'Wajah dan suara video Anda', icon: UserRound },
  settings: { href: '/dashboard/settings', label: 'Akun & koneksi', short: 'Akun', hint: 'Identitas, profil bisnis, koneksi', icon: Settings },
  users: { href: '/dashboard/users', label: 'Pengguna', hint: 'Akses, paket, dan data pengguna', icon: UsersRound },
  reports: { href: '/dashboard/reports', label: 'Laporan', hint: 'Pendapatan dan pengeluaran', icon: BarChart3 },
  branding: { href: '/dashboard/branding', label: 'Branding Asiko', hint: 'Produk dan materi promosi Asiko', icon: Megaphone },
  // The connector's Chrome window, live (VPS or PC): posting progress, TikTok Studio and Flow, without going through
  // the Flow account list first.
  layar: { href: '/dashboard/layar', label: 'Layar connector', short: 'Layar', hint: 'Lihat dan kendalikan Chrome connector', icon: Monitor },
  more: { href: '/dashboard/more', label: 'Lainnya', hint: 'Semua menu', icon: LayoutGrid },
};
const sideGroups = [
  { label: 'Kerja', ids: ['overview', 'brief', 'review', 'content', 'schedule', 'catalog'] },
  { label: 'Bisnis', ids: ['affiliate', 'billing'] },
  { label: 'Alat', ids: ['character', 'visual'] },
  { label: 'Akun', ids: ['settings'] },
];
const adminGroup = { label: 'Super admin', ids: ['layar', 'users', 'reports', 'branding'] };
const bottomIds = ['overview', 'review', 'brief', 'schedule', 'more'];
const moreIds = ['content', 'catalog', 'character', 'affiliate', 'billing', 'visual', 'settings'];
const adminIds = adminGroup.ids;
const sectionHints: Record<string, string> = {
  overview: 'Semua pekerjaan Anda di satu tempat.', brief: 'Isi singkat, lalu Asiko mengerjakan sisanya.',
  review: 'Pantau semua karyawan AI bekerja, antrean render, dan hasil video.', content: 'Naskah dan caption yang siap ditinjau atau sudah terjadwal.',
  schedule: 'Video yang akan diposting, dalam WIB.', catalog: 'Produk yang dipakai Asiko untuk caption dan video.',
  affiliate: 'Ajak kreator lain dan dapatkan komisi.', billing: 'Pilih paket yang pas dengan ritme konten Anda.',
  visual: 'Latar tempat yang dipakai di video profil ini. Foto produk ada di menu Produk.', office: 'Lihat tim agent AI bekerja.',
  character: 'Satu karakter yang sama di setiap video Anda.', users: 'Lihat data pengguna, beri akses, dan atur paket.',
  reports: 'Pendapatan, pengeluaran, dan laba bersih Asiko.', branding: 'Produk dan materi promosi untuk akun TikTok Asiko.',
  settings: 'Akun TikTok, produksi, Google Flow, dan profil bisnis.', more: 'Semua menu Asiko ada di sini.',
  layar: 'Jendela Chrome connector secara langsung: posting TikTok, login TikTok dan Google Flow.',
};
const shortTime = new Intl.DateTimeFormat('id-ID', {weekday:'short', hour:'2-digit', minute:'2-digit', timeZone:'Asia/Jakarta'});
const wib = new Intl.DateTimeFormat('id-ID', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Jakarta'});
const key = 'asko-workspace-demo-v1';
// Feedback/masukan: no in-app form exists, so the button opens the user's mail
// app. The address can be pointed at the real support mailbox at build time
// via NEXT_PUBLIC_ASIKO_FEEDBACK_EMAIL without a code change.
export const FEEDBACK_MAILTO = 'mailto:'
  + (process.env.NEXT_PUBLIC_ASIKO_FEEDBACK_EMAIL || 'support@asistenkonten.my.id')
  + '?subject=' + encodeURIComponent('Masukan untuk Asiko')
  + '&body=' + encodeURIComponent('Halo admin Asiko,\n\nMasukan / kendala saya:\n\n\nHalaman tempat kendala terjadi:\n');

const tiktokLabels = {
  // Posting goes through the TikTok account signed in to the connector's Chrome window; the developer app is optional.
  unconfigured: 'Belum terhubung',
  disconnected: 'Belum terhubung',
  connected: 'Terhubung',
  expired: 'Koneksi kedaluwarsa',
  unavailable: 'Status tidak dapat dibaca',
};

export function Workspace({section, privateMode, admin = true, viewer, flowPilot, flowConnectHref, tiktok, tiktokAccount, tiktokAccountId, tiktokAccounts, tiktokSetup, tiktokResult, screen, accountSlotMode = 'off', azkaMode = false}: {
  // Lane azka aktif (flag server): elemen render Flow lama disembunyikan.
  azkaMode?: boolean;
  section: string;
  // Layar connector: the machine and the guide (login TikTok / Flow) asked for in the link.
  screen?: { machine?: string; guide?: 'tiktok' | 'flow' };
  accountSlotMode?: 'off' | 'internal' | 'on';
  privateMode: boolean;
  admin?: boolean;
  viewer?: Viewer;
  flowPilot: boolean;
  flowConnectHref?: string;
  tiktok: keyof typeof tiktokLabels;
  tiktokAccount?: {displayName?: string; username?: string; canUpload: boolean; openId?: string}; tiktokAccountId?: string;
  tiktokAccounts?: {openId: string; username?: string; displayName?: string; status: string; active: boolean; canPublish: boolean; browser?: boolean}[];
  tiktokSetup?: {configured:boolean;missing:string[];redirectIssue?:string;expectedRedirect?:string;callbackPath?:string};
  tiktokResult?: string;
}) {
  const router = useRouter();
  // TikTok, Flow and the production queue belong to the owner's side: only super admins use them.
  const ops = privateMode && admin;
  const superAdmin = privateMode && viewer?.role === 'super_admin';
  const [switchingAccount, setSwitchingAccount] = useState(false);
  async function switchTikTok(openId: string) {
    if (switchingAccount) return;
    setSwitchingAccount(true);
    try {
      // The TikTok account chosen here belongs to the profile that is open.
      // Link first: the server refuses an account owned by another profile,
      // and that refusal must not leave the global active account switched.
      if (privateMode) {
        const linked = await fetch('/api/profiles', { method: 'PATCH', headers: {'content-type':'application/json'}, body: JSON.stringify({link: openId, username: tiktokAccounts?.find(item => item.openId === openId)?.username, profileId: demo?.activeProfileId}) });
        if (!linked.ok) throw Error();
      }
      const response = await fetch('/api/integrations/tiktok/accounts', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({openId}) });
      if (!response.ok) throw Error();
      location.reload();
      setNotice('Akun TikTok aktif diganti.');
    } catch { setNotice('Akun belum bisa diganti. Coba lagi.'); }
    finally { setSwitchingAccount(false); }
  }
  const [demo, setDemo] = useState<Demo | null>(null);
  // The plan that applies: from the account on a real site, from the saved workspace in the local workspace.
  const planId = viewer?.plan ?? demo?.plan ?? 'FREE';
  const currentPlan = plans.find(plan => plan.id === planId) ?? plans[0];
  const [activeDraft, setActiveDraft] = useState<string>();
  const [caption, setCaption] = useState('');
  const [showBriefForm, setShowBriefForm] = useState(false);
  const [briefSeed, setBriefSeed] = useState<Idea>();
  // Akun & koneksi: one view per part, chosen with the tabs or the sidebar (the address keeps the part, e.g. #gemini).
  const settingsTabs: [string,string][] = [['akun','Identitas'],['gemini','AI Gemini'],['tiktok','TikTok'],...(ops?[['produksi','Produksi profil'],['tiktok-shop','TikTok Shop'],...(azkaMode ? [] : [['flow','Google Flow']] as [string,string][])] as [string,string][]:[]),...(privateMode && (accountSlotMode==='on' || superAdmin)?[['slot','Akun Terhubung']] as [string,string][]:[]),['profil','Profil bisnis']];
  const [settingsTab, setSettingsTab] = useState('akun');
  useEffect(() => {
    if (section !== 'settings') return;
    const aliases: Record<string,string> = {'tiktok-accounts-heading':'tiktok','account-production-heading':'produksi','general-settings':'profil','identity-heading':'akun','account-slots-heading':'slot'};
    const read = () => { const hash = location.hash.slice(1).split('#').pop() ?? ''; const tab = aliases[hash] ?? hash; setSettingsTab(settingsTabs.some(([id]) => id === tab) ? tab : 'akun'); };
    read();
    // Next's <Link> changes only the hash with history.pushState, which fires no hashchange: re-read after any click.
    const later = () => setTimeout(read, 0);
    addEventListener('hashchange', read); addEventListener('popstate', read); document.addEventListener('click', later);
    return () => { removeEventListener('hashchange', read); removeEventListener('popstate', read); document.removeEventListener('click', later); };
  }, [section, ops]); // eslint-disable-line react-hooks/exhaustive-deps
  const [postWhen, setPostWhen] = useState<'auto'|'custom'>('auto');
  async function copyDraftText(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(label + ' disalin.');
    } catch {
      setNotice('Clipboard tidak tersedia. Salin teks secara manual.');
      setManualCopy({ label, value });
    }
  }
  const [manualCopy, setManualCopy] = useState<{ label: string; value: string }>();
  const [notice, setNotice] = useState('');
  const [briefFeedback,setBriefFeedback]=useState<SubmitFeedbackState>(null);
  const [profileFeedback,setProfileFeedback]=useState<SubmitFeedbackState>(null);
  const [draftFeedback,setDraftFeedback]=useState<SubmitFeedbackState>(null);
  const [captionFeedback,setCaptionFeedback]=useState<SubmitFeedbackState>(null);
  const [productFeedback,setProductFeedback]=useState<SubmitFeedbackState>(null);
  const [qualityFeedback,setQualityFeedback]=useState<SubmitFeedbackState>(null);
  const [filter, setFilter] = useState('all');
  const version = useRef(0);
  // The stored workspace as this tab last received it: the base of the merge when a save meets a newer version.
  const base = useRef<Demo | undefined>(undefined);
  const saving = useRef(false);
  // Retry of the same brief reuses its draft id, so a lost response never duplicates the draft.
  const pendingBrief = useRef<{fingerprint:string;id:string}|undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [connectingTikTok, setConnectingTikTok] = useState(false);
  const [tiktokConnectError, setTikTokConnectError] = useState(false);
  const [tiktokConnectMessage, setTikTokConnectMessage] = useState('');
  const [flowStatus, setFlowStatus] = useState<FlowStatus>();
  // After "Nyalakan connector" the status is checked every few seconds for a while, so the chip turns green quickly.
  const [fastPoll, setFastPoll] = useState(0);
  // TikTok Shop creators connected for the yellow cart (read once for the production settings).
  const [shopCreators, setShopCreators] = useState<{openId:string;username:string;canPost:boolean}[]>([]);
  useEffect(() => {
    if (!ops || section !== 'settings') return;
    fetch('/api/integrations/tiktok-shop', {cache:'no-store'}).then(r => r.ok ? r.json() : undefined).then(value => value && setShopCreators(value.connections ?? [])).catch(() => undefined);
  }, [ops, section]);

  const hasTikTok = tiktok === 'connected' || tiktok === 'expired';
  const [disconnectingTikTok, setDisconnectingTikTok] = useState(false);
  const [disconnectError, setDisconnectError] = useState(false);

  async function disconnectTikTok() {
    if (!window.confirm('Putuskan sambungan TikTok dari Asiko?')) return;
    setDisconnectingTikTok(true);
    setDisconnectError(false);
    try {
      const response = await fetch('/api/integrations/tiktok/connect', { method: 'DELETE' });
      if (!response.ok) throw new Error('TikTok disconnect failed');
      window.location.replace('/dashboard/settings');
    } catch {
      setDisconnectError(true);
      setDisconnectingTikTok(false);
    }
  }

  async function startTikTokConnection() {
    setConnectingTikTok(true);
    setTikTokConnectError(false);
    try {
      const response = await fetch(hasTikTok ? '/api/integrations/tiktok/connect?switch=1' : '/api/integrations/tiktok/connect', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const details = await response.json().catch(()=>({}));
        if(details.code==='tiktok_oauth_unconfigured') {
          const missing=Array.isArray(details.missing)?details.missing.join(', '):'TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REDIRECT_URI';
          const reason=details.redirectIssue==='origin_must_be_https'?'ASKO_PRIVATE_ORIGIN lokal masih HTTP; TikTok OAuth web memerlukan origin HTTPS.':details.redirectIssue==='redirect_must_be_https'?'Redirect TikTok wajib memakai HTTPS.':details.redirectIssue==='redirect_mismatch'?'Redirect URI tidak sama dengan ASKO_PRIVATE_ORIGIN + callback path.':'';
          setTikTokConnectMessage(`Login TikTok belum dikonfigurasi. Pengelola perlu mengisi ${missing}. ${reason} Buka petunjuk TikTok Developer di bawah.`.trim());
          throw new Error('TikTok Login Kit belum siap. Lihat petunjuk konfigurasi di bawah.');
        }
        throw new Error('TikTok connection unavailable');
      }
      const { authorizationUrl } = await response.json();
      const url = new URL(authorizationUrl);
      if (url.origin !== 'https://www.tiktok.com') throw new Error('Invalid TikTok URL');
      window.location.assign(url.href);
    } catch {
      setTikTokConnectError(true);
      setConnectingTikTok(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    if (privateMode) {
      // A momentary 502 while the web service restarts (deploy) must not
      // strand the dashboard on an error screen: retry a few times first.
      const loadRemote = async (attempt = 0): Promise<void> => {
        try {
          const response = await fetch('/dashboard/workspace-data', {cache:'no-store',signal:controller.signal});
          if (!response.ok) throw Error('Workspace unavailable');
          const snapshot = await response.json();
          version.current = snapshot.version;
          base.current = workspaceSchema.parse(snapshot.data);
          setDemo(base.current);
        } catch {
          if (controller.signal.aborted) return;
          if (attempt < 4) { await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1))); return loadRemote(attempt + 1); }
          setLoadError(true);
        }
      };
      void loadRemote();
      return () => controller.abort();
    }
    function load() {
      try {
        const data = localStorage.getItem(key);
        setDemo(data ? workspaceSchema.parse(JSON.parse(data)) : initial);
      } catch {
        setNotice('Data ruang kerja tidak dapat dibaca. Salinan di browser tetap tersedia.');
        setLoadError(true);
      }
    }
    load();
    function sync(event: StorageEvent) { if (event.key === key || event.key === null) load(); }
    window.addEventListener('storage',sync);
    return () => window.removeEventListener('storage',sync);
  }, [privateMode]);
  useEffect(() => {
    if (azkaMode || !ops || !flowStatus?.code || flowStatus.code !== 'flow_host_unavailable') return;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification('Asiko menunggu PC', {body:'Nyalakan PC dan Asiko Connector agar antrean produksi video dilanjutkan.'});
  }, [ops, flowStatus?.code]);
  // Push notifications: the permission is asked from the "Aktifkan notifikasi" button (PC status); here an existing
  // permission is only kept working.
  useEffect(() => { if (ops) void refreshPush(); }, [ops]);
  useEffect(() => {
    if (!ops) return;
    let cancelled = false;
    let failures = 0;
    const load = async () => { try { const response = await fetch('/api/flow/status', {cache:'no-store'});
      if (!response.ok) throw Error('status ' + response.status);
      const value = await response.json(); failures = 0; if (!cancelled) setFlowStatus(value);
    } catch { failures++; if (!cancelled && failures >= 3) setFlowStatus({code:'flow_host_unavailable'}); } };
    const fast = fastPoll > Date.now();
    void load(); const timer = setInterval(load, fast ? 3000 : 15000);
    const slow = fast ? setTimeout(() => setFastPoll(0), fastPoll - Date.now()) : undefined;
    return () => { cancelled = true; clearInterval(timer); if (slow) clearTimeout(slow); };
  }, [ops, fastPoll]);

  // Photos that older versions kept only in this browser move to the server once.
  useEffect(() => {
    if (!privateMode) return;
    void moveBrowserPhotos().then(moved => { if (moved) { setNotice(moved + ' foto dari browser ini dipindahkan ke server Asiko.'); dispatchEvent(new Event('asiko:photos')); } }).catch(() => undefined);
  }, [privateMode]);

  async function save(next: Demo) {
    if (saving.current) return false;
    const valid = workspaceSchema.safeParse(next);
    if (!valid.success) {
      setNotice('Data tidak valid atau kapasitas ruang kerja sudah tercapai.');
      return false;
    }
    saving.current = true;
    setBusy(true);
    try {
      if (privateMode) {
        // Autopilot and the scheduler change the stored workspace by themselves, so a save often meets a newer
        // version. This tab's own changes are then put on top of the newest copy (lib/workspace-merge) and sent again.
        let data: Demo = valid.data;
        for (let attempt = 0; ; attempt++) {
          const response = await fetch('/dashboard/workspace-data', {
            method:'PUT', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({version:version.current,data}),
          });
          if (response.status === 409) {
            const code = await response.json().catch(() => null) as {code?: string} | null;
            const latest = code?.code === 'profile_changed' || attempt >= 2 ? undefined
              : await fetch('/dashboard/workspace-data', {cache:'no-store'}).then(r => r.ok ? r.json() : undefined).catch(() => undefined);
            const theirs = latest ? workspaceSchema.safeParse(latest.data) : undefined;
            const merged = theirs?.success && base.current ? workspaceSchema.safeParse(merge3(base.current, data, theirs.data)) : undefined;
            if (!latest || !theirs?.success || !merged?.success) {
              setNotice(code?.code === 'profile_changed' ? 'Profil bisnis aktif diganti di tab lain. Muat ulang halaman untuk melanjutkan.'
                : 'Perubahan Anda bentrok dengan perubahan lain (misalnya jadwal yang sama). Salin perubahan yang belum tersimpan, lalu muat ulang halaman.');
              return false;
            }
            version.current = latest.version;
            base.current = theirs.data;
            data = merged.data;
            continue;
          }
          if (!response.ok) {
            const problem = await response.json().catch(() => null) as {code?: string; detail?: string} | null;
            setNotice(saveErrorMessage(response.status, problem?.code, problem?.detail));
            return false;
          }
          const snapshot = await response.json();
          version.current = snapshot.version;
          base.current = snapshot.data;
          setDemo(snapshot.data);
          break;
        }
      } else {
        localStorage.setItem(key, JSON.stringify(valid.data));
        setDemo(valid.data);
      }
      return true;
    } catch {
      setNotice('Penyimpanan gagal dikonfirmasi. Muat ulang halaman untuk memeriksa data.');
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  function openDraft(draft: Draft) {
    setActiveDraft(draft.id);
    setCaption(cleanCaption(draft.caption));
    setNotice(''); setCaptionFeedback(null); setProductFeedback(null); setDraftFeedback(null);
  }
  const catalogName = demo ? catalogLabel(demo.profile.persona,demo.profile.category) : 'Katalog';
  const products = (demo?.products ?? []).filter(item=>item.persona===demo?.profile.persona && (item.persona!=='UMKM_OFFLINE' || item.category===demo.profile.category));
  async function linkProduct(draft:Draft, productId:string) {
    if (!demo) return;
    const product = products.find(item=>item.id===productId && item.persona===draft.brief.persona);
    if (productId && !product) { setProductFeedback(errorFeedback('Produk itu tidak ditemukan di katalog profil ini.')); return; }
    setProductFeedback(busyFeedback('Menyimpan produk…'));
    if (await save({...demo,drafts:demo.drafts.map(item=>item.id===draft.id?{...item,product}:item)})) {
      setNotice(product ? 'Katalog ditautkan ke draft.' : 'Tautan katalog dilepas.');
      setProductFeedback(okFeedback(product ? 'Produk tersimpan di draft.' : 'Tautan produk dilepas.'));
    } else setProductFeedback(errorFeedback('Produk belum tersimpan. Coba lagi.'));
  }
  const title = navItems[section]?.label ?? 'Asiko';
  const addButton = <Link href="/dashboard/brief" className="btn btn-primary"><Plus size={18}/> Briefing baru</Link>;
  // What a video will really be made at: its profile's production settings, unless changed for that video alone
  // (the same rule the server uses when the connector renders it).
  const effective = (draft: Draft): Draft => {
    if (draft.qualityOverride) return draft;
    const own = demo?.productionProfiles?.find(item => item.accountId === draft.tiktokAccountId);
    return own ? {...draft, brief: {...draft.brief, duration: own.duration, resolution: own.resolution}} : draft;
  };
  const scheduled = (demo?.drafts.filter(draft => draft.scheduledAt) ?? []).map(effective);
  const upcoming = [...scheduled].filter(item => Date.parse(item.scheduledAt!) > Date.now() - 3_600_000)
    .sort((a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!));
  const [calendarMonth,setCalendarMonth]=useState(()=>new Date());
  const [calendarDraft,setCalendarDraft]=useState<Draft>();
  // The finished video of the draft open in the schedule window, played there ("Putar video").
  const [calendarVideo,setCalendarVideo]=useState<{id:string;url?:string;error?:boolean}>();
  async function playCalendarVideo(draftId:string){
    setCalendarVideo({id:draftId});
    try{const response=await fetch('/api/integrations/tiktok/schedule?preview='+encodeURIComponent(draftId),{cache:'no-store'});if(!response.ok)throw Error();const blob=await response.blob();if(!blob.size)throw Error();setCalendarVideo({id:draftId,url:URL.createObjectURL(blob)});}
    catch{setCalendarVideo({id:draftId,error:true});}
  }
  const draft = demo?.drafts.find(item => item.id === activeDraft);

  // The account's daily posting times: those saved in Produksi akun, else 19.00 WIB for a TikTok account that has
  // none yet (the profile created with its first brief), else the workspace's own times.
  const postingTimes = ops&&tiktokAccountId
    ? (demo?.productionProfiles?.find(item=>item.accountId===tiktokAccountId)?.recommendedTimes ?? ['19:00'])
    : (demo?.production?.recommendedTimes ?? ['19:00']);

  async function createBrief(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!demo) return;
    const formEl=event.currentTarget;
    setBriefFeedback(busyFeedback('Menyimpan brief dan memasukkan produksi ke antrean…'));
    const briefFail=(text:string,field?:string,action?:NonNullable<SubmitFeedbackState>['action'])=>{setNotice(text);setBriefFeedback(errorFeedback(text,field,action));focusField(formEl,field);};
    const form = new FormData(formEl);
    const fields = ['title','goal','audience','tone','restrictions','cadence','cta'] as const;
    const values = Object.fromEntries(fields.map(field => [field, String(form.get(field) ?? '').trim()]));
    if(!values.restrictions)values.restrictions='Tidak ada klaim atau detail di luar informasi produk.';
    if(!values.cadence)values.cadence='Slot rekomendasi berikutnya.';
    const savedProduction=demo.productionProfiles?.find(item=>item.accountId===tiktokAccountId);
    const duration=savedProduction?.duration??String(form.get('duration')||defaultFlowDuration);
    const resolution=savedProduction?.resolution??(form.get('resolution')==='720p'?'720p':'360p');
    const brief = {...values,duration,resolution, persona: demo.profile.persona} as Brief;
    const error = validateBrief(brief, demo.drafts.length, currentPlan.videos);
    if (error) return briefFail(error,error.toLowerCase().includes('topik')||error.toLowerCase().includes('judul')?'title':error.toLowerCase().includes('manfaat')?'goal':error.toLowerCase().includes('siapa')?'audience':undefined);
    const product = products.find(item=>item.id===form.get('product'));
    let productionProfiles=demo.productionProfiles??[];
    if(ops&&tiktokAccountId&&!savedProduction){
      productionProfiles=[...productionProfiles,{accountId:tiktokAccountId,videosPerDay:1,duration:duration as FlowDuration,resolution:resolution as '360p'|'720p',recommendedTimes:['19:00'],enabled:true}];
    }
    let scheduledAt=nextRecommendedSlot(Date.now(),postingTimes,demo.drafts.flatMap(item=>item.scheduledAt?[item.scheduledAt]:[]));
    if(form.get('when')==='custom'){
      // A time the person picked (WIB). The video needs time to render on the PC first, so it must be at least 30 minutes away.
      const date=String(form.get('postDate')??''), time=String(form.get('postTime')??'');
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^\d{2}:\d{2}$/.test(time))return briefFail('Pilih tanggal dan jam posting.','postDate');
      scheduledAt=jakartaToUTC(date,time);
      if(Date.parse(scheduledAt)<Date.now()+30*60000)return briefFail(azkaMode ? 'Pilih jam posting minimal 30 menit dari sekarang, agar video sempat dibuat azka.' : 'Pilih jam posting minimal 30 menit dari sekarang, agar video sempat dirender.','postTime');
      if(demo.drafts.some(item=>item.scheduledAt&&Math.abs(Date.parse(item.scheduledAt)-Date.parse(scheduledAt))<60000))return briefFail('Sudah ada video lain di jam itu. Pilih jam lain.','postTime',{label:'Lihat jadwal',href:'/dashboard/schedule'});
      if(planId==='FREE'&&scheduled.some(item=>jakartaWeek(Date.parse(item.scheduledAt!))===jakartaWeek(Date.parse(scheduledAt))))return briefFail('Paket Free menyediakan satu jadwal per minggu.','postDate',{label:'Lihat paket',href:'/dashboard/plans'});
    }
    // Free supports one scheduled post per week; don't bypass that plan limit when selecting the automatic slot.
    else if(planId==='FREE'){while(scheduled.some(item=>jakartaWeek(Date.parse(item.scheduledAt!))===jakartaWeek(Date.parse(scheduledAt))))scheduledAt=new Date(Date.parse(scheduledAt)+7*86400000).toISOString();}
    // Written only once the time is valid, so a mistake in the form never spends a Gemini call.
    const copy = await writeCopy(brief, product);
    const {caption, direction} = copy;
    const copyNote = copy.note;
    const fingerprint=JSON.stringify([brief,product?.id,scheduledAt,tiktokAccountId]);
    if(pendingBrief.current?.fingerprint!==fingerprint)pendingBrief.current={fingerprint,id:crypto.randomUUID()};
    const next: Draft = {id:pendingBrief.current.id, brief, product, caption, scheduledAt, direction, tiktokAccountId: tiktokAccountId || undefined, ...(briefSeed&&!briefSeed.evergreen?{trend:true}:{})};
    let nextDemo={...demo,drafts:[next,...demo.drafts.filter(item=>item.id!==next.id)],productionProfiles};
    if (await save(nextDemo)) {
      pendingBrief.current=undefined;
      setBriefSeed(undefined);
      setPostWhen('auto');
      setNotice('Brief tersimpan. Asiko mengatur jadwal produksi otomatis.'+copyNote);
      setBriefFeedback(okFeedback('Brief tersimpan. Produksi otomatis jalan.'));
      if(ops&&tiktokAccountId){
        try{const response=await fetch('/api/production/schedule',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({draftId:next.id})});const result=await response.json();if(!response.ok)throw Error(result.code??'production_schedule_unavailable');nextDemo={...nextDemo,drafts:nextDemo.drafts.map(item=>item.id===next.id?{...item,scheduledAt:result.scheduledAt}:item)};await save(nextDemo);setNotice('Brief tersimpan · produksi masuk antrean · tayang '+wib.format(new Date(result.scheduledAt))+' WIB.'+copyNote);}
        catch(error){const text='Brief dan jadwal tersimpan. Produksi belum masuk antrean: '+(error instanceof Error?error.message:azkaMode ? 'periksa TikTok di Pengaturan.' : 'periksa Flow/TikTok di Pengaturan.');setNotice(text);setBriefFeedback(errorFeedback(text,undefined,{label:azkaMode?'Periksa TikTok':'Periksa Flow/TikTok',href:'/dashboard/settings#tiktok'}));return;}
        setBriefFeedback(okFeedback('Brief tersimpan · produksi masuk antrean.'));
        setTimeout(()=>{setShowBriefForm(false);router.push('/dashboard/review');},900);
      }else setTimeout(()=>{setShowBriefForm(false);router.push('/dashboard/content');},900);
    }
  }

  // Sari and Bima: caption and spoken lines from the caption route (Gemini with the account's key when connected),
  // or the local template when that is not possible.
  // Review kuliner: the nine-shot plan of a culinary draft (credits and length shown before it renders).
  const foodPlanOf = (d: Draft) => d.brief.persona==='UMKM_OFFLINE' && d.product?.food ? foodPlan({ persona: d.brief.persona, title: d.brief.title, product: { name: d.product.name },
    food: d.product.food, dialect: demo?.profile.dialect, direction: d.direction } as Parameters<typeof foodPlan>[0], d.brief.resolution ?? '360p') : undefined;
  // Review kuliner: the outlet details and the profile's dialect go to the writers with the product.
  const foodOf = (product: Product) => product.persona==='UMKM_OFFLINE' && product.food ? { food: product.food, ...(demo?.profile.dialect ? { dialect: demo.profile.dialect } : {}) } : {};
  async function writeCopy(brief: Brief, product?: Product): Promise<{caption:string;direction?:Draft['direction'];note:string}> {
    const fallback = {caption:contentCaption(brief,product),note:''};
    if (!privateMode) return fallback;
    try {
      const response=await fetch('/api/production/caption',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:brief.title,goal:brief.goal,audience:brief.audience,tone:brief.tone,persona:brief.persona,cta:brief.cta,restrictions:brief.restrictions,product:product?{name:product.name,knowledge:product.knowledge.slice(0,1500),category:product.category,...foodOf(product)}:undefined})});
      const result=await response.json();
      if(!response.ok)return fallback;
      // Browser mode (or the server was just refused for its region): write with Gemini from this browser.
      if(result.code==='browser'||result.code==='location'){
        try{
          const made=await captionInBrowser({title:brief.title,goal:brief.goal,audience:brief.audience,tone:brief.tone,persona:brief.persona,cta:brief.cta,restrictions:brief.restrictions},product?{name:product.name,knowledge:product.knowledge.slice(0,1500),category:product.category,...foodOf(product)}:undefined);
          return {caption:made.caption??fallback.caption,direction:made.direction,note:made.caption?' Caption dan naskah ditulis Gemini.':' Caption memakai template: '+geminiErrorMessage(made.problem)};
        }catch(error){return {...fallback,note:' Caption memakai template: '+geminiErrorMessage(error)};}
      }
      return {caption:(typeof result.caption==='string'&&result.caption.trim()?result.caption:fallback.caption).slice(0,1820),
        direction:result.direction&&Array.isArray(result.direction.lines)&&result.direction.lines.length>=3?{lines:result.direction.lines.slice(0,8).map((line:unknown)=>String(line).trim().slice(0,160)).filter(Boolean),product_notes:String(result.direction.product_notes??'').trim().slice(0,300)}:undefined,
        note:result.source==='gemini'?' Caption dan naskah ditulis Gemini.':typeof result.message==='string'?' Caption memakai template: '+result.message:''};
    } catch { return fallback; }
  }

  // (save failure feedback is set below via briefFeedback in createBrief's else)
  // Puts a saved brief in the render queue right away (the server also checks every few seconds).
  async function queueProduction(draftId: string) {
    try {
      const response=await fetch('/api/production/schedule',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({draftId})});
      const result=await response.json();
      if(!response.ok)throw Error(result.code??'production_schedule_unavailable');
      setNotice('Produksi masuk antrean · posting '+wib.format(new Date(result.scheduledAt))+' WIB.');
      return true;
    } catch(error) {
      setNotice('Draft dan jadwal tersimpan. Produksi belum masuk antrean: '+(error instanceof Error?error.message:azkaMode ? 'periksa TikTok di Pengaturan.' : 'periksa Flow/TikTok di Pengaturan.'));
      return false;
    }
  }

  async function storeSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!demo || !draft) return;
    const formEl=event.currentTarget; setDraftFeedback(busyFeedback('Menyimpan jadwal…'));
    const fail=(text:string,field?:string)=>{setNotice(text);setDraftFeedback(errorFeedback(text,field));focusField(formEl,field);};
    const fields = new FormData(formEl);
    const date = String(fields.get('date'));
    const time = String(fields.get('time'));
    const instant = new Date(date+'T'+time+':00+07:00');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time) || !Number.isFinite(instant.getTime()) || new Date(instant.getTime()+7*3600000).toISOString().slice(0,16) !== date+'T'+time) return fail('Pilih tanggal dan jam yang valid.','date');
    const scheduledAt = jakartaToUTC(date,time);
    const error = validateSchedule(scheduledAt, scheduled.map(item=>item.id),Date.now(),draft.id);
    if (error) return fail(error,'time');
    if (!cleanCaption(caption)) return fail('Isi caption sebelum menyimpan jadwal.');
    const weekStart = new Date(date+'T00:00:00Z');
    weekStart.setUTCDate(weekStart.getUTCDate() - (weekStart.getUTCDay()+6)%7);
    const end = weekStart.getTime() + 7*86400000;
    if (planId === 'FREE' && scheduled.some(item => {
      const localTime = Date.parse(item.scheduledAt!)+7*3600000;
      return localTime >= weekStart.getTime() && localTime < end;
    })) return fail('Paket Free menyediakan satu jadwal per minggu.','date');
    if (await save({...demo,drafts:demo.drafts.map(item=>item.id===draft.id?{...item,caption:cleanCaption(caption),scheduledAt}:item)})) {
      setDraftFeedback(okFeedback('Jadwal tersimpan dalam WIB.'));
      setNotice('Jadwal tersimpan dalam WIB.');
      setTimeout(()=>{setActiveDraft(undefined);router.push('/dashboard/schedule');},900);
    } else setDraftFeedback(errorFeedback('Jadwal belum tersimpan. Coba lagi.',undefined,{label:'Coba lagi',onClick:()=>formEl.requestSubmit()}));
  }

  async function storeProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!demo) return;
    const formEl=event.currentTarget; setProfileFeedback(busyFeedback('Menyimpan profil…'));
    const fail=(text:string,field?:string)=>{setNotice(text);setProfileFeedback(errorFeedback(text,field));focusField(formEl,field);};
    const fields = new FormData(formEl);
    const profile = Object.fromEntries(Object.keys(initial.profile).map(field=>[field,String(fields.get(field)??'').trim()])) as Profile;
    if (!profile.name || !labels[profile.persona]) return fail('Isi nama dan pilih persona profil.',!profile.name?'name':'persona');
    if (profile.persona==='UMKM_OFFLINE' && (!profile.category || (!isKuliner(profile.persona,profile.category) && (!profile.address || !profile.hours)))) return fail('Profil UMKM membutuhkan kategori, alamat outlet, dan jam buka.',!profile.category?'category':!profile.address?'address':'hours');
    // An older profile has no voice yet: it becomes a woman's. The form always sends one from now on.
    // Voice and character are set in Karakter; the business profile form keeps them as they are.
    // No dialect chosen is relaxed Indonesian: the field is left out rather than stored empty.
    const { dialect, ...rest } = profile;
    if (await save({...demo,profile:{...rest,...(dialect && dialect in DIALECTS ? { dialect } : {}),voice:demo.profile.voice==='male'?'male':'female',characterName:demo.profile.characterName}})) { setNotice('Profil bisnis tersimpan.'); setProfileFeedback(okFeedback('Profil bisnis tersimpan.')); } else setProfileFeedback(errorFeedback('Profil belum tersimpan. Coba lagi.',undefined,{label:'Coba lagi',onClick:()=>formEl.requestSubmit()}));
  }

  const hubIds = superAdmin ? [...moreIds, ...adminIds] : moreIds;
  const groups = superAdmin ? [...sideGroups, adminGroup] : sideGroups;
  const child = hubIds.includes(section);
  const bottomCurrent = (id: string) => id === section || (id === 'more' && child);
  const activeIndex = bottomIds.findIndex(bottomCurrent);
  const pcOffline = flowStatus?.code === 'flow_host_unavailable';
  const pcState = pcStateOf(flowStatus);
  const azka = azkaMode || flowStatus?.azka?.enabled === true;
  const azkaView = azka && flowStatus?.azka?.enabled ? azkaStatusView(flowStatus) : null;
  const queueOf = new Map((flowStatus?.queue ?? []).map(item => [item.draftId, item]));
  // Agenda posting: upcoming slots plus the most recent overdue slots that are
  // still unresolved (not posted, not handed to TikTok's scheduler), so a
  // missed slot stays visible with its overdue badge instead of dropping off
  // the Jadwal page an hour after its time.
  const agendaItems = [
    ...upcoming,
    ...scheduled.filter(item => {
      const at = Date.parse(item.scheduledAt!);
      const queueItem = queueOf.get(item.id);
      return at <= Date.now() - 3_600_000 && at > Date.now() - 7 * 86_400_000
        && queueItem?.state !== 'posted' && queueItem?.reason !== 'tiktok_scheduled';
    }).sort((a, b) => Number(queueOf.get(a.id)?.state === 'skipped') - Number(queueOf.get(b.id)?.state === 'skipped')
      || Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!)).slice(-5),
  ];
  const draftTitles = Object.fromEntries((demo?.drafts ?? []).map(item => [item.id, item.brief.title]));
  const startConnector = () => setFastPoll(Date.now() + 90_000);
  const planName = currentPlan.name;
  const hasProducts = (demo?.products ?? []).length > 0;
  const steps = [
    { title: 'Lengkapi produk', text: 'Caption dan video dibuat dari deskripsi produk. Tanpa produk, hasilnya generik.', href: '/dashboard/catalog', action: 'Tambah produk', done: hasProducts },
    { title: 'Tulis briefing', text: 'Cukup isi topik, manfaat, dan untuk siapa. Sisanya otomatis.', href: '/dashboard/brief', action: 'Buat briefing', done: (demo?.drafts.length ?? 0) > 0 },
    ...(ops ? [{ title: 'Sambungkan TikTok', text: azka ? 'Login TikTok sekali di layar connector posting. Video azka diposting lewat jendela itu.' : 'Login TikTok sekali di layar connector. Video diposting lewat jendela itu, tanpa aplikasi tambahan.', href: '/dashboard/settings#tiktok', action: 'Sambungkan TikTok', done: hasTikTok }] : []),
    { title: 'Lihat hasil', text: azka ? 'Asiko menulis caption, membuat video azka, mengedit, lalu memposting sesuai jadwal.' : 'Asiko menulis caption, merender, mengedit, lalu memposting sesuai jadwal.', href: '/dashboard/review', action: 'Buka CCTV Office', done: scheduled.length > 0 },
  ];
  const nextStep = steps.findIndex(step => !step.done);

  return <ThumbProvider privateMode={ops}><div className="app">
    <aside className="side" aria-label="Navigasi samping">
      <div className="side-head"><Logo href="/dashboard"/></div>
      <nav className="side-nav" aria-label="Menu utama">{groups.map(group=><div className="side-group" key={group.label}>
        <p className="side-label">{group.label}</p>
        {group.ids.map(id=>{
          const item=navItems[id]; const Icon=item.icon;
          return <div key={id}>
            <Link href={item.href} className={'side-link'+(id==='brief'?' side-link-cta':'')} aria-current={section===id?'page':undefined}><Icon size={18}/><span>{item.label}</span></Link>
            {id==='settings'&&section==='settings'&&<div className="side-sub">{settingsTabs.map(([tab,label])=><a key={tab} href={'#'+tab} onClick={()=>setSettingsTab(tab)} aria-current={settingsTab===tab?'page':undefined}>{label}</a>)}</div>}
          </div>;
        })}
      </div>)}</nav>
      <div className="side-foot">
        <a href={FEEDBACK_MAILTO} className="side-link"><MessageCircle size={18}/><span>Kirim masukan</span></a>
        <Link href="/" className="side-link"><ArrowUpRight size={18}/><span>Beranda situs</span></Link>
        {privateMode && <form method="post" action="/api/auth/logout"><button type="submit" className="side-link"><LogOut size={18}/><span>Keluar</span></button></form>}
      </div>
    </aside>
    <div className="app-body">
      <header className="topbar" data-child={child}>
        <div className="topbar-left">
          <Logo href="/dashboard" className="topbar-logo"/>
          <Link href="/dashboard/more" className="topbar-back" aria-label={`Kembali ke Lainnya dari ${title}`}><ChevronLeft size={22}/><span>{title}</span></Link>
          <span className="topbar-crumb">Ruang kerja <ChevronRight size={14}/> <b>{title}</b></span>
        </div>
        <div className="topbar-right">
          {ops
            ? <PcStatus status={flowStatus} titles={draftTitles} onStart={startConnector}/>
            : !privateMode ? <span className="tag">Ruang kerja lokal</span> : null}
          {section!=='brief'&&<Link href="/dashboard/brief" className="topbar-add" aria-label="Buat briefing" title="Buat briefing"><Plus size={18}/><span>Briefing</span></Link>}
          <ThemeToggle/>
          {demo && <AccountMenu privateMode={privateMode} profileName={demo.profile.name} persona={demo.profile.persona} username={viewer?.username || undefined} label={superAdmin ? 'Super admin' : planName}
            tiktokNames={Object.fromEntries((tiktokAccounts ?? []).map(item => [item.openId, '@' + (item.username ?? item.displayName ?? 'tiktok')]))}/>}
        </div>
      </header>
      <a className="skip-link" href="#konten">Lewati ke konten</a><main className="app-main" id="konten">
      <div className="page" key={section}>
      <header className="page-head"><div><h1>{title}</h1><p>{azka && section==='review' ? 'Pantau tim AI, antrean azka, dan hasil video.' : azka && section==='settings' ? 'Akun TikTok, produksi, dan profil bisnis.' : azka && section==='layar' ? 'Jendela Chrome connector posting: posting dan login TikTok.' : sectionHints[section] ?? (privateMode?'Ruang kerja privat Asiko':'Ruang kerja lokal Asiko')}</p></div>{section==='content'&&<div className="btn-row">{addButton}</div>}</header>
      {ops && <UrgentAlerts azkaMode={azka} blockers={section==='overview'?flowStatus?.health?.filter(item=>!['render-failed','post-stopped','held','ready-late'].some(key=>item.key===key||item.key.startsWith(key+':'))):flowStatus?.health} showWarnings onStart={startConnector}/>}
      {ops && !azka && pcOffline && (section==='overview'||section==='review') && !flowStatus?.health?.some(item=>item.key==='pc-offline') && <section className="work-card compact-status" role="status" aria-live="polite"><span className="pill pill-bad">PC atau Connector offline</span><p className="compact-help">{flowStatus?.production?.message ?? 'Produksi perlu PC dan Asiko Connector menyala. Antrean dilanjutkan setelah PC aktif.'}</p><ConnectorStart onStart={startConnector}/></section>}
      {busy&&<p role="status" className="compact-help">Menyimpan…</p>}
      {loadError ? <p role="alert" className="work-notice">{notice || 'Ruang kerja gagal dimuat. Coba muat ulang halaman.'}</p> : !demo ? <div className="skeleton-page" role="status" aria-label="Memuat ruang kerja"><span className="skel skel-hero"/><div className="skel-row"><span className="skel"/><span className="skel"/><span className="skel"/></div><span className="skel skel-card"/></div> : <>
        {notice&&<p role="status" className="work-notice">{notice}</p>}
        {section==='review' && <StudioMedia key={section} review={section==='review'} privateMode={privateMode} products={products} drafts={demo.drafts.map(effective)} azkaMode={azka}/>}
        {section==='visual' && (privateMode ? <BackgroundLibrary profileName={demo.profile.name} azkaMode={azka}/> : <StudioMedia key={section} review={false} privateMode={privateMode} products={products} drafts={demo.drafts.map(effective)}/>)}
        {section==='overview'&&<>
          {/* A video that failed after Flow may have charged credits waits for the owner: its reason and "Coba lagi" are on the home page. */}
          {ops&&(()=>{const failed=(flowStatus?.queue??[]).filter(item=>item.state==='failed'&&item.retry);return failed.length?<section className="work-card compact-status failed-videos" role="alert"><span className="pill pill-bad">{failed.length} video gagal dibuat</span>
            {failed.slice(0,3).map(item=>{const title=demo?.drafts.find(draft=>draft.id===item.draftId)?.brief.title??item.title??'Video';return <div key={item.draftId} className="pc-pop-item" data-failed><p className="compact-help"><b>{title}</b> · {queueLabel(item,pcState,'',azka)?.text}</p><RetryButton azkaMode={azka} id={item.draftId} title={title} strong/></div>;})}</section>:null;})()}
          {/* A finished video whose posting stopped: its time has usually passed, so it is no longer under "Akan tayang"; it is shown here with its reason and the button. */}
          {/* Also a finished video that is still waiting after its time (nothing could post it): its credits were spent, so it is offered a new time instead of being left behind. */}
          {ops&&(()=>{const stopped=(flowStatus?.queue??[]).filter(item=>item.state==='post_failed'||item.state==='ready'&&!!item.suggest?.length||item.state==='ready'&&Date.parse(item.scheduledAt)<Date.now()-30*60_000&&!!item.autoRetry);return stopped.length?<section className="work-card compact-status failed-videos" role="alert"><span className="pill pill-bad">{stopped.length} video sudah jadi tapi belum tayang</span>
            <p className="compact-help">Konten yang terlewat dilewati otomatis dan tidak di-retry sistem — fokus ke konten baru. Tekan Coba lagi hanya bila kamu sendiri mau mempostingnya. Video yang hasil postingnya tidak pasti dicek dulu ke TikTok Studio agar tidak tayang dua kali.</p>
            {stopped.slice(0,5).map(item=>{const title=demo?.drafts.find(draft=>draft.id===item.draftId)?.brief.title??item.title??'Video';const held=item.reason==='qc_failed';const failed=item.state==='post_failed'||item.state==='skipped';const owner=held||item.state==='skipped'||!!item.autoRetry?.owner;return <div key={item.draftId} className="pc-pop-item" data-failed><p className="compact-help"><b>{title}</b> · jadwal {wib.format(new Date(item.scheduledAt))} WIB · {failed?queueLabel(item,pcState,'',azka)?.text:'Terlewat, belum terposting'+(item.reason?' · '+queueLabel(item,pcState,'',azka)?.text:'')}</p>
              {!owner&&item.autoRetry&&<p className="compact-help">Dicoba lagi otomatis{item.autoRetry.kind==='verify'?' (dicek dulu ke TikTok agar tidak dobel)':''} · percobaan {item.autoRetry.attempt} dari {item.autoRetry.budget}{autoRetryWaitingText(item)}.</p>}
              {held&&<p className="compact-help">{renderProvenanceText(item,azka)}</p>}{owner&&<div className="missed-actions">{failed&&<RetryButton azkaMode={azka} id={item.draftId} title={title} post={!held} approve={held} strong quiet={!!item.suggest?.length}/>}{held&&<RetryButton azkaMode={azka} id={item.draftId} title={title} regenerate strong/>}{!!item.suggest?.length&&<RescheduleButton id={item.draftId} title={title} suggest={item.suggest}/>}</div>}</div>;})}
            <p className="compact-help">Tombol hanya muncul bila keputusanmu memang dibutuhkan (cek visual, atau hasil posting tetap tidak pasti sesudah dicek ke TikTok). Videonya bisa ditonton di CCTV Office.</p></section>:null;})()}
          {superAdmin&&<ErrorCleanup azkaMode={azka}/>}
          <section className="welcome">
            <div>
              <span className="eyebrow" style={{color:'#FF7A33'}}>{upcoming[0]?'Berikutnya tayang':'Halo, '+demo.profile.name}</span>
              <h2>{upcoming[0]?upcoming[0].brief.title:'Siap bikin video berikutnya?'}</h2>
              <p>{upcoming[0]?`${wib.format(new Date(upcoming[0].scheduledAt!))} WIB · ${upcomingMetaText({ briefDuration: upcoming[0].brief.duration, resolution: upcoming[0].brief.resolution, azkaMode: azka, renderMachine: queueOf.get(upcoming[0].id)?.render?.machine, existingVideo: ['ready','posting','posted'].includes(queueOf.get(upcoming[0].id)?.state ?? '') })} · ${ops&&queueOf.get(upcoming[0].id)?.state==='failed'&&queueOf.get(upcoming[0].id)?.retry?'videonya gagal dibuat; tekan Coba lagi di atas.':'diposting otomatis.'}`:azka ? 'Tulis satu brief. Asiko menulis caption, membuat videonya dengan azka, lalu memposting ke TikTok sesuai jadwal.' : 'Tulis satu brief. Asiko menulis caption, membuat videonya di Google Flow, lalu memposting ke TikTok sesuai jadwal.'}</p>
              <div className="btn-row">{upcoming[0]?<Link href="/dashboard/review" className="btn btn-outline">Buka CCTV Office</Link>:<Link href="/dashboard/brief" className="btn btn-outline">Buat briefing</Link>}</div>
            </div>
            <div className="welcome-art" style={{['--logo-leg' as string]:'#fff'}}><Monogram size={150}/></div>
          </section>
          <div className="work-stats">
            {([['Konten dibuat',String(demo.drafts.length),Clapperboard],['Terjadwal',String(upcoming.length),CalendarDays],['Produk',hasProducts?String((demo.products??[]).length):'Belum ada',Package]] as const).map(([label,value,Icon])=><article className="stat" key={label}><span className="stat-icon"><Icon size={20}/></span><div><strong><CountUp value={value}/></strong><span>{label}</span></div></article>)}
          </div>
          <BeginnerWizard profileName={demo.profile.name} persona={demo.profile.persona} products={products} scheduled={scheduled.length} autopilot={(demo.productionProfiles??[]).some(item=>item.autopilot)} azkaMode={azka}/>
          {ops&&(()=>{const broken=(flowStatus?.queue??[]).filter(fixable);return broken.length?<section className="work-card compact-status" role="status"><span className="pill pill-warn">{broken.length} video belum diproduksi</span><p className="compact-help">{queueLabel(broken[0],pcState,'',azka)?.text}. {azka ? 'Asiko bisa memindahkannya ke akun TikTok profil ini dan langsung memasukkannya ke antrean azka.' : 'Asiko bisa memindahkannya ke akun TikTok profil ini dan langsung memasukkannya ke antrean render.'}</p><FixButton ids={broken.map(item=>item.draftId)}/></section>:null;})()}
          {upcoming.length>0&&<><div className="section-h"><h2>Akan tayang</h2><Link href="/dashboard/schedule" className="text-link">Lihat jadwal</Link></div>
            <div className="hscroll">{upcoming.slice(0,10).map(item=><button type="button" className="vcard" key={item.id} onClick={()=>setCalendarDraft(item)}>
              <VideoThumb draftId={item.id} title={item.brief.title} productId={item.product?.id} status={shortTime.format(new Date(item.scheduledAt!))} tone="accent"/>
              <span className="vcard-title">{item.brief.title}</span><span className="vcard-meta">{upcomingMetaText({ briefDuration: item.brief.duration, resolution: item.brief.resolution, azkaMode: azka, renderMachine: queueOf.get(item.id)?.render?.machine, existingVideo: ['ready','posting','posted'].includes(queueOf.get(item.id)?.state ?? '') })}</span>
              {ops&&(()=>{const label=queueLabel(queueOf.get(item.id),pcState,azka?'':nextRefill(flowStatus),azka) ?? { tone: 'warn', text: 'Status belum terbaca' };return <span className="vcard-state" data-tone={label.tone}><StatusIcon kind={queueIconOf(queueOf.get(item.id),azka)} size={14}/> {label.text}</span>;})()}
            </button>)}</div></>}
          <div className="section-h"><h2>Langkah berikutnya</h2></div>
          <div className="steps">{steps.map((step,index)=><article className="step" key={step.title} data-done={step.done} data-next={index===nextStep}>
            <span className="step-n">{step.done?'✓':index+1}</span><h3>{step.title}</h3><p>{step.text}</p>
            <Link href={step.href} className={'btn btn-small '+(index===nextStep?'btn-primary':'btn-outline')}>{step.action}</Link>
          </article>)}</div>
          <div className="section-h"><h2>Status akun</h2><Link href="/dashboard/settings" className="text-link">Kelola akun</Link></div>
          <section className="work-card"><div className="btn-row">
            <span className={'pill '+(tiktok==='connected'?'pill-ok':'pill-warn')}>TikTok {ops&&tiktokAccount?.username?'@'+tiktokAccount.username+' · '+tiktokLabels[tiktok]:tiktokLabels[tiktok]}</span>
            {ops?capabilitySummary(flowStatus,Date.now(),azka).map(item=><span key={item.key} className={'pill '+(item.tone==='ok'?'pill-ok':item.tone==='warn'?'pill-warn':'pill-bad')} title={item.text}>{item.label}: {item.text}</span>)
              :<span className="pill">{azka ? 'Render azka otomatis' : 'Google Flow diatur admin'}</span>}
            <span className="pill pill-plain">Paket {planName}</span>
          </div></section>
        </>}
        {section==='catalog'&&<Catalog key={demo.profile.persona+demo.profile.category} privateMode={privateMode} label={catalogName} persona={demo.profile.persona} category={demo.profile.category} products={products} save={product=>save({...demo,products:[...(demo.products??[]).filter(item=>item.id!==product.id),product]})}/>}
        {section==='brief'&&privateMode&&<IdeaFinder persona={demo.profile.persona} business={demo.profile.name} category={demo.profile.category} products={products}
          use={idea=>{setBriefSeed(idea);setShowBriefForm(true);requestAnimationFrame(()=>document.getElementById('brief-form')?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'}))}}/>}
        {section==='brief'&&!showBriefForm&&<section className="work-card add-product-card"><div><h2>Buat briefing</h2><p>Isi beberapa hal penting. Asiko akan membuat dan menjadwalkan konten.</p></div><button type="button" className="btn btn-primary" onClick={()=>setShowBriefForm(true)}><Plus size={18}/> Buat briefing</button></section>}
        {section==='brief'&&showBriefForm&&<form onSubmit={createBrief} className="work-card form-grid" id="brief-form" key={briefSeed?.title??'blank'}>
          {briefSeed&&<p className="full work-notice">Ide dari Raka: <b>{briefSeed.title}</b>. Ubah isinya bila perlu.</p>}
          {ops&&tiktokAccountId&&<p className="full compact-help">Akun aktif: <strong>@{tiktokAccount?.username??'TikTok'}</strong> · {azka ? 'dibuat azka 720p; durasi dan jam posting mengikuti' : 'durasi, resolusi, dan jam posting mengikuti'} <Link className="text-link" href="/dashboard/settings#produksi">Produksi profil</Link>.</p>}
          {!privateMode&&<p className="full compact-help">Persona <b>{labels[demo.profile.persona]}</b> · <Link className="text-link" href="/dashboard/settings">Ubah akun</Link></p>}
          <BriefProduct products={products} privateMode={privateMode}/>
          <Field label="Topik atau nama produk" name="title" defaultValue={briefSeed?.title} maxLength={100}/>
          <Field label="Manfaat utama untuk pelanggan" name="goal" defaultValue={briefSeed?.goal} maxLength={200}/>
          <Field label="Untuk siapa?" name="audience" defaultValue={briefSeed?.audience} maxLength={200}/>
          <PostTimeField mode={postWhen} setMode={setPostWhen} times={postingTimes}
            taken={demo.drafts.flatMap(item=>item.scheduledAt?[item.scheduledAt]:[])} settingsHref={ops&&tiktokAccountId?'/dashboard/settings#produksi':undefined}/>
          <details className="full"><summary>Lanjutan</summary><div className="form-grid"><Field label="Gaya penyampaian" name="tone" defaultValue="Santai, natural, dan meyakinkan" maxLength={100}/><label>Ajakan<select name="cta">{personaCTAs[demo.profile.persona].map(value=><option key={value}>{value}</option>)}</select></label><Field label="Hal yang harus dihindari" name="restrictions" optional defaultValue="Tidak ada batasan khusus." maxLength={300}/><Field label="Catatan" name="cadence" optional defaultValue="Slot berikutnya" maxLength={150}/>{(!privateMode||!tiktokAccountId)&&<DurationPicker azkaMode={azka}/>}</div></details>
          <p className="full compact-help">{ops||!privateMode?'Asiko membuat caption, video, editing, lalu memposting otomatis di jam yang dipilih.':'Asiko menyimpan caption dan jadwalnya. Video dan posting otomatis berjalan setelah admin mengaktifkan produksi untuk akun Anda.'}</p>
          <SubmitFeedback feedback={briefFeedback}/>
          <div className="btn-row full"><SubmitButton className="btn btn-primary" type="submit" busy={busy} busyLabel="Menyimpan…"><Sparkles size={16}/> Mulai produksi</SubmitButton><button className="btn btn-outline" type="button" onClick={()=>{setShowBriefForm(false);setBriefSeed(undefined)}}>Batal</button></div>
        </form>}
        {section==='content'&&<section className="work-card">
          <div className="section-title-row"><div className="seg" role="group" aria-label="Filter status">{([['all','Semua'],['ready','Siap ditinjau'],['scheduled','Terjadwal']] as const).map(([value,label])=><button type="button" key={value} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{label}</button>)}</div></div>
          <DraftGrid items={demo.drafts.filter(item=>filter==='all'||(filter==='ready'?!item.scheduledAt:!!item.scheduledAt&&Date.parse(item.scheduledAt)>Date.now()-3_600_000))} queue={queueOf} open={openDraft} empty="Belum ada konten untuk status ini." azkaMode={azka}/>
        </section>}
        {section==='schedule'&&<><Agenda items={agendaItems} queue={queueOf} open={setCalendarDraft} azkaMode={azka}/><ContentCalendar items={scheduled} queue={queueOf} month={calendarMonth} setMonth={setCalendarMonth} open={setCalendarDraft} azkaMode={azka}/></>}
        {section==='affiliate'&&(privateMode?<AffiliatePanel copy={copyDraftText} superAdmin={superAdmin}/>:<section className="work-card"><h2>Program affiliate Asiko</h2><p className="compact-help">Program affiliate berjalan di akun produksi. Masuk ke akun Asiko Anda untuk membuat kode dan tautan referral.</p></section>)}
        {section==='character'&&<CharacterPage profileName={demo.profile.name} ops={ops} plan={planId} voice={demo.profile.voice ?? 'female'} characterName={demo.profile.characterName ?? ''} characterMode={demo.profile.characterMode} characterLock={demo.profile.characterLock ?? ''} production={ops}
          save={value=>save({...demo,profile:{...demo.profile,voice:value.voice,characterName:value.characterName,characterMode:value.characterMode,characterLock:value.characterLock}})} azkaMode={azka}/>}
        {section==='layar'&&superAdmin&&privateMode&&<RemoteScreen embedded initialMachine={screen?.machine} guide={screen?.guide} azkaMode={azka}/>}
        {section==='users'&&superAdmin&&<AdminUsers/>}
        {section==='reports'&&superAdmin&&<AdminReports/>}
        {section==='branding'&&superAdmin&&<BrandingKit persona={demo.profile.persona} products={demo.products ?? []} save={async (items: Product[])=>save({...demo,products:[...(demo.products??[]).filter(item=>!items.some((next: Product)=>next.id===item.id)),...items]})}/>}
        {section==='more'&&<>
          <div className="hub">{hubIds.map((key,index)=>{const item=navItems[key];const Icon=item.icon;return <Link key={key} href={item.href} className="hub-link" style={{['--i' as string]:index}}><span className="stat-icon"><Icon size={20}/></span><div><strong>{item.label}</strong><small>{azka && key==='layar' ? 'Lihat Chrome connector posting TikTok' : azka && key==='settings' ? 'Identitas, profil bisnis, TikTok' : azka && key==='review' ? 'Pantau tim AI, antrean azka, dan hasil video' : item.hint}</small></div><ChevronRight size={18}/></Link>})}</div>
          <div className="hub-actions"><a href={FEEDBACK_MAILTO} className="btn btn-outline"><MessageCircle size={18}/> Kirim masukan / laporkan kendala</a><Link href="/" className="btn btn-outline"><ArrowUpRight size={18}/> Beranda situs</Link>{privateMode&&<form method="post" action="/api/auth/logout"><button type="submit" className="btn btn-outline"><LogOut size={18}/> Keluar</button></form>}</div>
        </>}
        {section==='billing'&&<><section className="work-card"><h2>Paket saat ini · {superAdmin?'Super admin (Business)':planName}</h2><p>{demo.drafts.length} dari {currentPlan.videos} video terpakai{viewer?.planUntil?' · berlaku sampai '+new Date(viewer.planUntil).toLocaleDateString('id-ID',{dateStyle:'long'}):''}{viewer?.planSource==='gift'?' · diberikan gratis oleh admin':''}.</p>{!superAdmin&&<p className="compact-help">Upgrade lewat transfer bank atau QRIS. Admin mengirim detail pembayaran dan invoice ke WhatsApp dan email akun Anda.</p>}</section>{azka && <section className="work-card" aria-label="Paket azka"><h2>Paket azka</h2>
          {azkaView ? <><p role="status">{azkaView.headline} · {azkaView.laneLine}</p>
            {azkaView.packageLine && <p className="compact-help" data-tone={azkaView.packageWarn?'bad':undefined}>{azkaView.packageLine}</p>}
            {azkaView.todayLine && <p className="compact-help">{azkaView.todayLine}</p>}
            <p className="compact-help">{azkaView.stockLine} · {azkaView.postingLine}</p></>
          : <p className="compact-help" role="status">Memeriksa paket azka…</p>}
        </section>}
        {!superAdmin&&<Pricing compact azkaMode={azka}/>}</>}
      {section==='settings'&&<div className="settings-stack">
        <nav className="seg settings-tabs" aria-label="Bagian pengaturan">{settingsTabs.map(([id,label])=><a key={id} href={'#'+id} onClick={()=>setSettingsTab(id)} aria-current={settingsTab===id?'page':undefined}>{label}</a>)}</nav>
        {settingsTab==='akun'&&<>
          {viewer && viewer.id !== 'owner' && <section className="work-card" aria-labelledby="identity-heading">
            <div className="section-title-row"><div><h2 id="identity-heading">Identitas akun</h2><p className="compact-help">Dipakai untuk login, konfirmasi pembayaran, pengingat, dan invoice.</p></div><Link href="/daftar?next=/dashboard/settings" className="btn btn-outline btn-small">Ubah identitas</Link></div>
            <dl className="facts">
              <div><dt>Nama lengkap</dt><dd>{viewer.fullName}</dd></div><div><dt>Username</dt><dd>@{viewer.username}</dd></div>
              <div><dt>Email</dt><dd>{viewer.email}</dd></div><div><dt>WhatsApp</dt><dd>+{viewer.whatsapp}</dd></div>
              <div><dt>Paket</dt><dd>{superAdmin ? 'Super admin · semua fitur Business' : planName + (viewer.planUntil ? ' · sampai ' + new Date(viewer.planUntil).toLocaleDateString('id-ID',{dateStyle:'medium'}) : '')}</dd></div>
            </dl>
          </section>}
          {(!viewer || viewer.id === 'owner') && <section className="work-card"><h2>Login cadangan pemilik</h2><p>Anda masuk dengan login owner. Identitas akun diatur saat masuk dengan Google.</p></section>}
          <details className="work-card"><summary>Riwayat akses dukungan</summary><p>Belum ada aktivitas.</p></details>
        </>}
        {settingsTab==='gemini'&&<>
          {privateMode && <GeminiSettings/>}
          {superAdmin && <TrendWords/>}
        </>}
        {settingsTab==='tiktok'&&<>
          {!ops && privateMode && <section className="work-card"><h2>TikTok & produksi otomatis</h2><p>{azka ? 'Koneksi akun TikTok, pembuatan video azka, dan posting otomatis untuk akun Anda diaktifkan oleh admin Asiko.' : 'Koneksi akun TikTok, render video lewat Google Flow, dan posting otomatis untuk akun Anda diaktifkan oleh admin Asiko.'} Hubungi admin lewat WhatsApp yang terdaftar untuk mengaktifkannya.</p></section>}
          {(ops || !privateMode) && <section className="work-card" aria-labelledby="tiktok-accounts-heading">
            <h2 id="tiktok-accounts-heading">Akun TikTok</h2>
            <p className="compact-help">Akun TikTok untuk profil <b>{demo.profile.name}</b>. Brief profil ini diproduksi dan diposting ke akun yang dipilih di sini; setiap akun punya jam posting sendiri.</p>
            {ops && (() => { const own = tiktokAccountsForProfile(tiktokAccounts ?? [], demo.profiles ?? [], demo.activeProfileId); return own.length > 0
              ? <label className="account-switcher">Akun aktif<select value={own.find(item=>item.active)?.openId ?? own[0].openId} disabled={switchingAccount} onChange={event=>void switchTikTok(event.target.value)}>{own.map(item=><option key={item.openId} value={item.openId}>@{item.username ?? item.displayName ?? 'akun'}{item.browser ? (azka ? ' · connector posting' : ' · Chrome VPS') : ''}{item.status === 'expired' ? (item.browser ? ' · tidak terlihat 24 jam' : ' · kedaluwarsa') : ''}</option>)}</select></label>
              : <p className="compact-help">Akun TikTok profil ini belum terdeteksi. Akun milik profil bisnis lain tidak ditampilkan dan tidak bisa dipilih di sini.</p>; })()}
            {ops && tiktokAccount && <p className="compact-help">Aktif: <strong>@{tiktokAccount.username ?? 'tanpa username'}</strong>{tiktokAccount.displayName && <> · {tiktokAccount.displayName}</>}{tiktokAccountId?.startsWith('browser:') && <> · diposting lewat Chrome connector (TikTok Studio)</>}</p>}
            {ops && <p className="compact-help">{azka ? 'Video azka diposting otomatis lewat TikTok Studio di jendela Chrome connector posting, dengan jeda seperti orang. Tidak perlu aplikasi TikTok Developer.' : <>Video diposting otomatis lewat TikTok Studio di jendela Chrome connector (PC atau VPS), dengan jeda seperti orang. Tidak perlu aplikasi TikTok Developer. Akun yang sudah login di jendela itu muncul di sini sendiri dengan tanda <b>Chrome VPS</b>.</>}</p>}
            {ops && <p><Link className={hasTikTok ? 'btn btn-outline' : 'btn btn-dark'} href="/dashboard/layar?for=tiktok">{hasTikTok ? 'Tambah akun TikTok lewat layar connector' : 'Login TikTok lewat layar connector'}</Link>{' '}
              {hasTikTok && <button className="btn btn-outline" type="button" disabled={connectingTikTok || disconnectingTikTok || switchingAccount} onClick={disconnectTikTok}>
                {disconnectingTikTok ? 'Memutuskan sambungan…' : 'Lepas akun ini'}</button>}</p>}
            {ops && <p className="compact-help">Login dilakukan langsung di halaman Asiko (tidak membuka tab atau aplikasi lain). Kata sandi Anda tidak disimpan Asiko; sesi login tetap di Chrome connector milik Anda.</p>}
            {ops && tiktok !== 'unconfigured' && <details><summary className="compact-help">Cara lain: aplikasi TikTok Developer (tidak wajib)</summary>
              <p className="compact-help">Hanya untuk pengelola yang memakai aplikasi TikTok Developer. Posting lewat jendela connector tidak membutuhkannya.</p>
              <p><button className="btn btn-outline btn-small" type="button" disabled={connectingTikTok || disconnectingTikTok || switchingAccount} onClick={startTikTokConnection}>
                {connectingTikTok ? 'Memeriksa koneksi TikTok…' : 'Sambungkan lewat aplikasi TikTok'}</button></p>
            </details>}
            {ops && tiktok === 'connected' && !tiktokAccount?.canUpload && <p>Sambungkan ulang TikTok untuk memberi izin profil dan unggah video.</p>}
            {tiktokConnectError && <p role="alert">{tiktokConnectMessage || 'TikTok gagal dibuka. Muat ulang halaman dan coba lagi.'}</p>}
            {ops && tiktokResult === 'cancelled' && <p role="status">Izin TikTok dibatalkan.</p>}
            {ops && tiktokResult === 'invalid' && <p role="status">Sesi TikTok tidak valid atau kedaluwarsa. Mulai lagi dari tombol sambungkan.</p>}
            {ops && tiktokResult === 'failed' && <p role="status">Koneksi lewat aplikasi TikTok gagal. Pakai cara utama: login TikTok lewat layar connector.</p>}
            {disconnectError && <p role="alert">Sambungan TikTok gagal diputuskan. Coba lagi.</p>}
          </section>}
          {superAdmin && <StaleTikTokAccounts/>}
        </>}
        {settingsTab==='tiktok-shop'&&ops&&<TikTokShopSettings onChange={setShopCreators}/>}
        {settingsTab==='produksi'&&<>
          {ops && tiktokAccountId && <section className="work-card" aria-labelledby="account-production-heading">
            <h2 id="account-production-heading">Produksi profil · {demo.profile.name}</h2>
            <p className="compact-help">Khusus profil ini{tiktokAccount?.username ? ` (@${tiktokAccount.username})` : ''}: {azka ? 'setiap profil punya jumlah posting, durasi, dan jam sendiri; video dibuat azka 720p.' : 'setiap profil punya jumlah posting, durasi, resolusi, dan jam sendiri sesuai personanya. Durasi dan resolusi berlaku untuk semua konten profil ini yang belum dirender, kecuali konten yang diatur sendiri di Jadwal.'}</p>
            <TikTokProductionProfile azkaMode={azka} accountId={tiktokAccountId} shopCreators={shopCreators} browser={tiktokAccountId.startsWith('browser:')}
              current={demo.productionProfiles?.find(item => item.accountId === tiktokAccountId)}
              save={profile => save({...demo, productionProfiles: [...(demo.productionProfiles ?? []).filter(item => item.accountId !== profile.accountId), profile],
                // Videos of this profile that follow its settings (not changed one by one) and are not rendered yet take the new values.
                drafts: demo.drafts.map(item => {
                  const state = queueOf.get(item.id)?.state;
                  const follows = !item.qualityOverride && (!item.tiktokAccountId || item.tiktokAccountId === profile.accountId) && !['rendering','ready','posting','posted','post_failed'].includes(state ?? '');
                  return follows ? {...item, brief: {...item.brief, duration: profile.duration, resolution: profile.resolution}} : item;
                })})}/>
          </section>}
          {ops && !tiktokAccountId && <section className="work-card"><h2>Produksi akun</h2><p>{azka ? 'Sambungkan akun TikTok dulu. Setelah itu, jumlah video per hari, durasi, dan jam posting diatur di sini.' : 'Sambungkan akun TikTok dulu. Setelah itu, jumlah video per hari, durasi, resolusi, dan jam posting diatur di sini.'}</p><p><a className="text-link" href="#tiktok">Buka TikTok</a></p></section>}
        </>}
        {settingsTab==='flow'&&!azka&&<>
          {!ops && privateMode && <section className="work-card"><h2>Google Flow</h2><p className="compact-help">Render video lewat Google Flow diatur oleh admin Asiko untuk akun Anda.</p></section>}
          {(ops || !privateMode) && <><FlowPool accounts={demo.flowAccounts ?? []} live={ops && privateMode ? flowAccountsOf(flowStatus) : undefined} creditSummary={ops && privateMode ? flowCreditSummary(flowStatus?.profiles) : undefined} busy={busy} connectHref={flowConnectHref}
            save={flowAccounts=>save({...demo,flowAccounts})}/>
          {ops && privateMode && <section className="work-card"><div className="integration-row">
            <div className="integration-label"><strong>PC &amp; connector</strong>
              <span className="integration-status">{({wait:'Memeriksa…',off:'Offline: nyalakan PC dan connector',warn:'Menyala, Flow belum siap',busy:'Sedang merender video',ok:'Siap'} as Record<string,string>)[pcState]}</span></div>
          </div><p className="compact-help">Akun Flow dipakai bersama oleh semua profil. Video hanya dibuat selama connector (PC atau VPS) menyala.</p></section>}</>}
        </>}
        {settingsTab==='slot'&&privateMode&&(accountSlotMode==='on'||superAdmin)&&<AccountSlots canOpenScreen={superAdmin} azkaMode={azka}/>}
        {settingsTab==='profil'&&privateMode&&<ProfilesManager tiktokNames={Object.fromEntries((tiktokAccounts ?? []).map(item => [item.openId, '@' + (item.username ?? item.displayName ?? 'tiktok')]))}/>}
        {settingsTab==='profil'&&<section className="work-card" aria-labelledby="profile-heading"><h2 id="profile-heading">Profil bisnis · {demo.profile.name}</h2>
          <p className="compact-help">Hanya untuk profil ini. Nama usaha dan jenisnya menentukan gaya caption dan ajakan di video.</p>
          <form className="form-grid" onSubmit={storeProfile}>
            <Field label="Nama profil" name="name" defaultValue={demo.profile.name} maxLength={80}/>
            <label>Persona<select name="persona" defaultValue={demo.profile.persona}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
            <label>Kategori UMKM<select name="category" defaultValue={demo.profile.category}><option value="">Pilih kategori</option>{['Kuliner','Fashion','Kecantikan','Kesehatan','Kerajinan','Otomotif','Rumah Tangga','Pendidikan','Hospitality','Retail Lokal','Lainnya'].map(item=><option key={item}>{item}</option>)}</select></label>
            <Field label="Alamat outlet (UMKM)" name="address" defaultValue={demo.profile.address} optional maxLength={200}/>
            <Field label="Jam buka (UMKM)" name="hours" defaultValue={demo.profile.hours} optional maxLength={100}/>
            <label>Logat di video review kuliner<select name="dialect" defaultValue={demo.profile.dialect ?? ''}><option value="">Indonesia santai</option>{Object.entries(DIALECTS).filter(([id])=>id!=='netral').map(([id,label])=><option key={id} value={id}>{label}</option>)}</select><span className="compact-help">Dipakai untuk UMKM offline · Kuliner: kreator bicara dengan logat ini.</span></label>
            <p className="full">Zona waktu · Asia/Jakarta</p><SubmitFeedback feedback={profileFeedback}/><SubmitButton type="submit" className="btn btn-dark" busy={busy} busyLabel="Menyimpan…">Simpan profil</SubmitButton>
          </form>
        </section>}
        </div>}
      </>}
      {draft&&demo&&<Modal title={draft.brief.title} onClose={()=>{setActiveDraft(undefined);setNotice('');setManualCopy(undefined)}} wide>
        <div className="draft-top"><span className="compact-help">{draft.brief.duration} detik · {labels[draft.brief.persona] ?? draft.brief.persona}{draft.scheduledAt ? ' · terjadwal ' + wib.format(new Date(draft.scheduledAt)) + ' WIB' : ' · belum dijadwalkan'}</span>
          <Link className="text-link" href="/dashboard/review" onClick={()=>setActiveDraft(undefined)}>Buka Ruang Tinjau <ArrowUpRight size={16} aria-hidden="true"/></Link></div>
        <section className="draft-section"><h3>1. Naskah per adegan</h3>
          {azka
            ? <div className="draft-preview"><h3>Ringkasan brief · {draft.brief.duration} detik</h3>
                {draft.direction?.lines?.length
                  ? <ol>{draft.direction.lines.map((line,index)=><li key={index}>{line}</li>)}</ol>
                  : <ol><li>Hook · Perkenalkan {draft.brief.title} dengan gaya {draft.brief.tone.toLowerCase()}.</li><li>Isi · Sampaikan tujuan “{draft.brief.goal}” kepada {draft.brief.audience}.</li><li>Penutup · Arahkan penonton ke {draft.brief.cta}.</li></ol>}
                <p>Batasan · {draft.brief.restrictions}</p>
                <p className="compact-help">Video dibuat azka 720p dari naskah ini, lalu diposting otomatis ke TikTok.</p></div>
            : <Storyboard onDone={()=>{setActiveDraft(undefined);setNotice('Render masuk antrean — video dibuat otomatis.');}} draftId={draft.id} version={JSON.stringify([draft.brief,draft.product?.id,draft.direction?.lines,draft.tiktokAccountId])} fallback={<div className="draft-preview"><h3>Ringkasan brief · {draft.brief.duration} detik</h3><ol><li>Hook · Perkenalkan {draft.brief.title} dengan gaya {draft.brief.tone.toLowerCase()}.</li><li>Isi · Sampaikan tujuan “{draft.brief.goal}” kepada {draft.brief.audience}.</li><li>Penutup · Arahkan penonton ke {draft.brief.cta}.</li></ol><p>Batasan · {draft.brief.restrictions}</p><p className="compact-help">Storyboard lengkap muncul di sini setelah draft tersimpan di dashboard produksi.</p></div>}/>}
        </section>
        <section className="draft-section"><h3>2. Produk di video</h3>
          {draft.product?<div className="draft-product"><strong>{draft.product.name}</strong>{draft.product.knowledge&&<p className="draft-clamp">{draft.product.knowledge}</p>}
            <div className="draft-meta">{draft.product.shopId&&<span>ID TikTok Shop · {draft.product.shopId}</span>}{draft.product.target&&safeTarget(draft.product.target,draft.product.persona)&&<a className="text-link" href={draft.product.target} target="_blank" rel="noreferrer">Buka tujuan CTA <ArrowUpRight size={15}/></a>}</div></div>
            :<p className="compact-help">Belum ada produk. Pilih dari katalog agar video dan keranjang kuning memakai produk yang benar.</p>}
          <form className="draft-inline" onSubmit={event=>{
            event.preventDefault();
            linkProduct(draft,String(new FormData(event.currentTarget).get('product')??''));
          }}>
            <label>Ganti produk<select key={draft.product?.id??'none'} name="product" defaultValue={draft.product?.id??''}>
              <option value="">Tanpa produk</option>
              {draft.product&&!products.some(item=>item.id===draft.product?.id)&&<option value={draft.product.id} disabled>{draft.product.name} · tersimpan di draft</option>}
              {products.filter(item=>item.persona===draft.brief.persona).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            <SubmitButton type="submit" className="btn btn-outline" busy={busy} busyLabel="Menyimpan…">Simpan produk</SubmitButton>
            <SubmitFeedback feedback={productFeedback}/>
          </form>
        </section>
        <section className="draft-section"><h3>3. Caption</h3>
          <textarea className="draft-caption" aria-label="Caption" value={caption} maxLength={1800} required onChange={event=>setCaption(event.target.value)}/>
          <div className="draft-actions"><span className="compact-help">{cleanCaption(caption).length}/1800 karakter</span>
            <button type="button" className="btn btn-outline btn-small" disabled={!cleanCaption(caption)}
              onClick={() => void copyDraftText(cleanCaption(caption), 'Caption')}><Copy size={15}/> Salin</button>
            <SubmitButton className="btn btn-dark btn-small" busy={busy} busyLabel="Menyimpan…" onClick={async ()=>{
              if (!cleanCaption(caption)) { setNotice('Caption tidak boleh kosong.'); setCaptionFeedback(errorFeedback('Caption tidak boleh kosong.')); return; }
              setCaptionFeedback(busyFeedback('Menyimpan caption…'));
              if (await save({...demo,drafts:demo.drafts.map(item=>item.id===draft.id?{...item,caption:cleanCaption(caption)}:item)})) { setCaption(cleanCaption(caption)); setNotice('Caption tersimpan.'); setCaptionFeedback(okFeedback('Caption tersimpan.')); }
              else setCaptionFeedback(errorFeedback('Caption belum tersimpan. Coba lagi.'));
            }}>Simpan caption</SubmitButton></div>
          <SubmitFeedback feedback={captionFeedback}/>
        </section>
        <section className="draft-section"><h3>4. Jadwal posting</h3>
          {draft.scheduledAt?<p>Terjadwal · <b>{wib.format(new Date(draft.scheduledAt))} WIB</b>. Video dibuat dan diposting otomatis.</p>:
          <form className="draft-inline" onSubmit={storeSchedule}>
            <Field label="Tanggal (WIB)" name="date" type="date"/><Field label="Jam (WIB)" name="time" type="time"/>
            <SubmitButton className="btn btn-dark" type="submit" busy={busy} busyLabel="Menyimpan jadwal…">Simpan jadwal</SubmitButton>
            <SubmitFeedback feedback={draftFeedback}/>
          </form>}
        </section>
        {!azka && <details className="draft-section draft-manual"><summary>Buat video manual di Google Flow (opsional)</summary>
          {(()=>{const food=foodPlanOf(draft);return food?<p>Review kuliner · hook + 8 shot dalam 3 scene, {food.clips} klip Omni Flash 1.2 (satu per shot), sekitar {food.duration} detik sebelum dipangkas; estimasi {food.credits} kredit Flow. Harga diucapkan, logat {DIALECTS[(demo.profile.dialect ?? 'netral') as keyof typeof DIALECTS]}. Teks hook, subtitle, banner ajakan, dan backsound ditambahkan di server.</p>:null;})()}
          {!foodPlanOf(draft)&&<p>Pilih Omni Flash 1.2 di Flow. Video {draft.brief.duration} detik dirender brief terkunci 5 scene terpisah (hook, try-on, close-up bukti, detail, CTA) untuk 8/10 detik, dengan resolusi {draft.brief.resolution ?? '360p'}; estimasi {flowCreditEstimate(draft.brief.duration, draft.brief.resolution ?? '360p')} kredit Flow. Hook tampil di detik pertama.</p>}
          <div className="draft-actions"><button type="button" className="btn btn-outline btn-small"
            onClick={() => void copyDraftText(videoPrompt(draft), 'Prompt video')}><Copy size={15}/> Salin prompt video</button>
          <a className="btn btn-outline btn-small" href="https://labs.google/fx/tools/flow" target="_blank" rel="noopener noreferrer">Buka Google Flow <ArrowUpRight size={15}/></a></div>
        </details>}
        {manualCopy && <label className="draft-section">{manualCopy.label}<textarea readOnly value={manualCopy.value} onFocus={event => event.target.select()}/></label>}
        {notice&&<p className="work-notice" role="status">{notice}</p>}
      </Modal>}
      {calendarDraft&&<Modal title={calendarDraft.brief.title} onClose={()=>{if(calendarVideo?.url)URL.revokeObjectURL(calendarVideo.url);setCalendarVideo(undefined);setCalendarDraft(undefined);}} wide><div className="result">{(()=>{const onTikTok=queueOf.get(calendarDraft.id)?.reason==='tiktok_scheduled';const finished=!onTikTok&&['ready','posting','posted','post_failed'].includes(queueOf.get(calendarDraft.id)?.state??'');const shown=calendarVideo?.id===calendarDraft.id?calendarVideo:undefined;return <div className="calendar-video"><VideoThumb draftId={calendarDraft.id} title={calendarDraft.brief.title} productId={calendarDraft.product?.id} duration={calendarDraft.brief.duration+' dtk'} playable={finished&&!shown?.url} onPlay={finished?()=>void playCalendarVideo(calendarDraft.id):undefined} video={shown?.url}/>
          {finished&&!shown?.url&&<button type="button" className="btn btn-outline btn-small" disabled={!!shown&&!shown.error} onClick={()=>void playCalendarVideo(calendarDraft.id)}>{shown&&!shown.error?'Memuat video…':'Putar video'}</button>}
          {onTikTok&&<p className="compact-help">Video ini sudah diserahkan ke TikTok dan tidak disimpan lagi di Asiko. Tonton atau ubah jadwalnya di aplikasi TikTok Studio › Postingan › Terjadwal.</p>}
          {shown?.error&&<p className="compact-help">Video belum bisa diputar dari server. Coba lagi sebentar, atau tonton di CCTV Office.</p>}</div>;})()}<div className="draft-preview"><strong>Jadwal posting</strong><p>{calendarDraft.scheduledAt&&wib.format(new Date(calendarDraft.scheduledAt))} WIB</p><p className="caption-preview">{calendarDraft.caption}</p><p>Video dibuat dan diposting otomatis.</p>
          {ops&&(()=>{const queued=queueOf.get(calendarDraft.id);const label=queueLabel(queued,pcState,azka?'':nextRefill(flowStatus),azka);if(!queued||!label)return null;
            const render=queued.state==='failed',post=queued.state==='post_failed'&&queued.reason!=='qc_failed';
            return <><p className="vcard-state" data-tone={label.tone}>{label.text}</p>
              <p className="compact-help">{calendarDraft.product && ['8','10'].includes(calendarDraft.brief.duration) ? 'Thumbnail krem arch dari frame hasil video tampil 0,1 detik di awal video dan dipakai sebagai cover TikTok. ' : ''}{queued.proof?.aiLabelAt||queued.proof?.contentCheckAt ? 'Bukti posting TikTok:'+proofText(queued)+'.' : 'Label AI dan pengecekan konten wajib diaktifkan dan diverifikasi saat upload ke TikTok; bukti link video tampil di sini sesudah dibuka dan dicocokkan.'}</p><ProofLink item={queued}/>
              {(render||post)&&<p><RetryButton azkaMode={azka} id={calendarDraft.id} title={calendarDraft.brief.title} post={post} strong/></p>}</>;})()}
        {(()=>{const queued=queueOf.get(calendarDraft.id);const locked=['rendering','ready','posting','posted','post_failed'].includes(queued?.state??'');return <form className="draft-quality" onSubmit={async event=>{event.preventDefault();const form=new FormData(event.currentTarget);const duration=String(form.get('duration'));const resolution=azka?'720p':form.get('resolution')==='720p'?'720p':'360p';const next={...calendarDraft,brief:{...calendarDraft.brief,duration,resolution},qualityOverride:true} as Draft;setQualityFeedback(busyFeedback('Menyimpan kualitas…'));if(demo&&await save({...demo,drafts:demo.drafts.map(item=>item.id===next.id?next:item)})){setCalendarDraft(next);setNotice(azka ? 'Durasi diperbarui. Video dibuat azka 720p.' : 'Durasi dan resolusi diperbarui. Video dibuat dengan pengaturan ini.');setQualityFeedback(okFeedback('Kualitas tersimpan.'));setTimeout(()=>setCalendarDraft(undefined),900);}else setQualityFeedback(errorFeedback('Kualitas belum tersimpan. Coba lagi.'));}}>
          <strong>Kualitas video</strong>
          <div className="form-grid"><label>Durasi<select name="duration" defaultValue={calendarDraft.brief.duration} disabled={locked}>{flowClipDurations.map(seconds=><option key={seconds} value={seconds}>{durationLabel(seconds,(calendarDraft.brief.resolution??'360p') as '720p',azka)}</option>)}</select></label>
          {azka
            ? <label>Resolusi<input name="resolution" value="720p (azka)" readOnly aria-readonly="true"/></label>
            : <label>Resolusi<select name="resolution" defaultValue={calendarDraft.brief.resolution ?? '360p'} disabled={locked}><option value="720p">720p</option><option value="360p">360p (±⅓ kredit)</option></select></label>}</div>
          <p className="compact-help">{locked
            ? (azka ? 'Video ini sudah/sedang dibuat azka, jadi durasinya tidak bisa diubah lagi.' : 'Video ini sudah dirender atau sedang dirender, jadi durasi dan resolusinya tidak bisa diubah lagi.')
            : azka ? 'Dibuat azka 720p. Durasi bisa diubah selama belum dibuat.'
            : `Perkiraan ${flowCreditEstimate(calendarDraft.brief.duration, (calendarDraft.brief.resolution ?? '360p') as '720p')} kredit Flow dengan pengaturan sekarang. Bisa diubah selama belum dirender.`}</p>
          {(()=>{const own=demo?.productionProfiles?.find(item=>item.accountId===calendarDraft.tiktokAccountId);return <p className="compact-help">{calendarDraft.qualityOverride?'Diatur khusus untuk konten ini.':own?`Mengikuti pengaturan profil (${own.duration} detik · ${own.resolution}).`:'Mengikuti pengaturan profil.'}</p>;})()}
          <SubmitFeedback feedback={qualityFeedback}/>
          {!locked&&<div className="btn-row"><SubmitButton className="btn btn-outline btn-small" busy={busy} busyLabel="Menyimpan…">Simpan kualitas</SubmitButton>
            {calendarDraft.qualityOverride&&<button type="button" className="text-link" onClick={async()=>{const own=demo?.productionProfiles?.find(item=>item.accountId===calendarDraft.tiktokAccountId);const next={...calendarDraft,brief:{...calendarDraft.brief,...(own?{duration:own.duration,resolution:own.resolution}:{})},qualityOverride:false} as Draft;if(demo&&await save({...demo,drafts:demo.drafts.map(item=>item.id===next.id?next:item)})){setCalendarDraft(next);setNotice('Konten ini kembali mengikuti pengaturan profil.');}}}>Ikuti pengaturan profil</button>}</div>}
        </form>;})()}
        </div></div></Modal>}
      </div>
      </main>
    </div>
    <nav className="bottom-nav" aria-label="Menu cepat">
      <span className="bottom-indicator" style={{['--i' as string]:Math.max(activeIndex,0)}} data-hidden={activeIndex<0||bottomIds[activeIndex]==='brief'}/>
      {bottomIds.map(key=>{const item=navItems[key];const Icon=item.icon;const fab=key==='brief';
        return <Link key={key} href={item.href} aria-current={bottomCurrent(key)?'page':undefined} data-fab={fab||undefined} aria-label={fab?item.label:undefined}>
          {fab?<i><Icon size={24}/></i>:<Icon size={22}/>}<span>{item.short??item.label}</span></Link>;})}
    </nav>
  </div></ThumbProvider>;
}

function flowPromptDuration(duration: string) {
  return Number(flowClipDurations.find(seconds => seconds === duration) ?? defaultFlowDuration);
}

function videoPrompt({ brief, product }: Draft) {
  const spokenOnly = cleanCaption;
  return JSON.stringify({
    durasiTargetDetik: flowPromptDuration(brief.duration),
    jumlahKlipMaksimal: flowMaxClips,
    resolusi: brief.resolution ?? '360p',
    judul: spokenOnly(brief.title),
    audiens: spokenOnly(brief.audience),
    gaya: spokenOnly(brief.tone),
    pembuka: 'HOOK di detik pertama: aksi konkret dan kalimat pembuka langsung diucapkan pada 0,0 detik, bukan gerakan kamera saja.',
    tujuan: spokenOnly(brief.goal),
    produk: product && { nama: spokenOnly(product.name), pengetahuan: spokenOnly(product.knowledge) },
    ajakanLisan: spokenOnly(brief.cta),
    batasanBriefing: spokenOnly(brief.restrictions),
    visual: 'Rekaman kamera produk fisik bergaya iklan profesional dengan realisme tinggi. Hindari CGI, animasi 3D, dan gaya kartun. Gunakan lensa sinematik 35 mm f/1.8, fokus tajam pada produk, kedalaman ruang alami dan bokeh lembut. Gunakan cahaya jendela pagi yang hangat, bayangan alami, serta pantulan laminasi foto dan detail serat kayu yang realistis jika material itu terlihat.',
    kebersihanFrame: 'Seluruh frame bebas teks. Jangan tampilkan huruf, angka, grafis teks, subtitle, watermark, logo pihak lain, atau tipografi acak. Sampaikan ajakan bertindak lewat suara.',
    suara: 'Gunakan Bahasa Indonesia percakapan untuk seluruh narasi dan dialog. Hindari bahasa Inggris. Suara kreator TikTok Indonesia yang hangat, percaya diri, kasual, ekspresif dan meyakinkan. Gunakan aksen wajar, intonasi bervariasi, penekanan alami, tempo nyaman, jeda napas, dan artikulasi jelas. Padukan suara dengan suasana adegan. Hindari nada monoton, formal, mekanis, seperti pembaca berita, atau promosi berlebihan.',
    voiceOver: editStyle(brief.persona, brief.tone).voice + ' Buat narasi singkat yang selesai sebelum klip berakhir. Gunakan fakta dari briefing dan katalog.',
  }, null, 2);
}

// A past draft is never still "Terjadwal": its label follows the real queue
// state (posted / failed / missed), and only a future native TikTok schedule
// may say "Terjadwal di TikTok" (audit 2026-12-18). `overdue` is separate
// from the status so the Jadwal page can badge a missed slot ("Lewat
// jadwal") next to what is actually happening with it: handed to TikTok,
// queued for a retry, failed, or still rendering. A slot already handed to
// TikTok's scheduler (or posted) is not overdue in Asiko any more.
export function draftStatusLabel(item: { scheduledAt?: string }, queueItem?: QueueItem, now = Date.now(), azkaMode = false):
  { status: string; short: string; tone: 'accent' | 'warn' | 'ok' | 'bad' | 'plain'; overdue: boolean } {
  if (!item.scheduledAt) return { status: 'Siap ditinjau', short: 'Ditinjau', tone: 'warn', overdue: false };
  const past = Date.parse(item.scheduledAt) < now;
  const handedToTikTok = queueItem?.reason === 'tiktok_scheduled'
    && (queueItem.state === 'ready' || queueItem.state === 'posted');
  const overdue = past && queueItem?.state !== 'posted' && queueItem?.state !== 'skipped' && !handedToTikTok;
  const label = (status: string, short: string, tone: 'accent' | 'warn' | 'ok' | 'bad' | 'plain') =>
    ({ status, short, tone, overdue });
  if (queueItem?.state === 'skipped') return label('Dilewati (terlewat) — tidak di-retry sistem', 'Dilewati', 'plain');
  if (queueItem?.state === 'posted') return label('Sudah tayang', 'Tayang', 'ok');
  if (handedToTikTok) return label('Terjadwal di TikTok', 'Di TikTok', 'ok');
  if (queueItem?.state === 'ready' && queueItem.reason === 'schedule_retry')
    return label('Antre retry jadwal TikTok', 'Antre retry', 'warn');
  if (queueItem?.state === 'ready' && queueItem.reason === 'schedule_unavailable')
    return label('Video siap · antre posting di jamnya', 'Antre posting', 'warn');
  if (queueItem?.state === 'ready' && queueItem.reason === 'qc_regenerated')
    return label('QC membuat ulang video', 'Dibuat ulang', 'warn');
  if (queueItem?.state === 'ready' && queueItem.reason)
    return label('Antre posting ulang', 'Antre retry', 'warn');
  if (queueItem?.state === 'ready') return label('Video siap · antre posting', 'Antre posting', 'accent');
  if (queueItem?.state === 'post_failed' && queueItem.reason === 'qc_failed')
    return label('Ditahan QC visual', 'Ditahan QC', 'bad');
  if (queueItem?.state === 'post_failed') return label('Gagal posting', 'Gagal posting', 'bad');
  if (queueItem?.state === 'failed')
    return label(queueItem.retry ? 'Gagal dibuat · bisa dicoba lagi' : 'Gagal dibuat', 'Gagal', 'bad');
  if (queueItem?.state === 'rendering') return azkaMode ? label('Sedang dibuat azka', 'Dibuat azka', 'accent') : label('Sedang dirender', 'Dirender', 'accent');
  if (queueItem?.state === 'posting') return label('Sedang diposting', 'Diposting', 'accent');
  if (azkaMode && queueItem?.state === 'queued') return label('Antre dibuat azka', 'Antre azka', 'accent');
  if (queueItem?.state === 'queued' && (queueItem.reason ?? '').startsWith('storyboard_'))
    return label('Menunggu storyboard/QC', 'Storyboard/QC', 'warn');
  if (queueItem?.state === 'queued') return label('Antre render', 'Antre render', 'accent');
  if (queueItem?.state === 'not_queued') return label('Belum masuk antrean', 'Belum antre', 'warn');
  if (Date.parse(item.scheduledAt) < now - 3_600_000) return label('Jadwal lewat', 'Lewat jadwal', 'warn');
  return label('Menunggu tayang', 'Menunggu', 'accent');
}
function DraftGrid({items,queue,open,empty,azkaMode=false}: {items:Draft[];queue?:Map<string,QueueItem>;open:(item:Draft)=>void;empty:string;azkaMode?:boolean}) {
  if (!items.length) return <Empty icon={Clapperboard} title={empty} description="Konten yang Anda buat di ruang kerja akan muncul di sini." action={<Link href="/dashboard/brief" className="btn btn-primary"><Plus size={18}/> Buat briefing</Link>}/>;
  return <div className="vgrid">{items.map(item=>{const label=draftStatusLabel(item,queue?.get(item.id),Date.now(),azkaMode);return <button type="button" className="vcard" key={item.id} onClick={()=>open(item)}>
    <VideoThumb draftId={item.id} title={item.brief.title} productId={item.product?.id} status={label.status} tone={label.tone}/>
    <span className="vcard-title">{item.brief.title}</span>
    <span className="vcard-meta">{item.scheduledAt?wib.format(new Date(item.scheduledAt))+' WIB':item.brief.duration+' detik · '+(azkaMode?'naskah siap':'storyboard siap')}</span>
  </button>;})}</div>;
}
function Agenda({items,queue,open,azkaMode=false}:{items:Draft[];queue?:Map<string,QueueItem>;open:(draft:Draft)=>void;azkaMode?:boolean}) {
  const day = new Intl.DateTimeFormat('id-ID',{weekday:'short',day:'numeric',month:'short',timeZone:'Asia/Jakarta'});
  const time = new Intl.DateTimeFormat('id-ID',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Jakarta'});
  const overdueCount = items.filter(item => draftStatusLabel(item, queue?.get(item.id), Date.now(), azkaMode).overdue).length;
  const skippedCount = items.filter(item => queue?.get(item.id)?.state === 'skipped').length;
  return <section className="work-card"><div className="section-title-row"><div><h2>Agenda posting</h2><p>{items.length
    ? `${items.length} video di agenda${overdueCount ? ` · ${overdueCount} lewat jadwal dan belum beres` : ''}${skippedCount ? ` · ${skippedCount} dilewati (terlewat, tidak di-retry sistem)` : overdueCount ? '' : ' menunggu tayang'}.`
    : 'Belum ada video yang menunggu tayang.'}</p></div></div>
    {items.length>0&&<ul className="rows">{items.slice(0,12).map(item=>{const label=draftStatusLabel(item,queue?.get(item.id),Date.now(),azkaMode);return <li key={item.id}><button type="button" className="row row-btn" onClick={()=>open(item)}>
      <VideoThumb size="sm" draftId={item.id} title={item.brief.title} productId={item.product?.id}/>
      <span className="row-body"><span className="row-title">{item.brief.title}</span>
        <span className="row-meta">{item.brief.duration} detik · {item.brief.resolution ?? '360p'}{item.product && ['8','10'].includes(item.brief.duration) ? ' · thumbnail 0,1 detik di awal video' : ''}{queue?.get(item.id)?.proof?.aiLabelAt || queue?.get(item.id)?.proof?.contentCheckAt ? proofText(queue.get(item.id)) : ' · label AI + pengecekan konten wajib diverifikasi saat upload'}{autoRetryWaitingText(queue?.get(item.id))}</span>
        <span className="schedule-badges">
          {label.overdue&&label.status!=='Jadwal lewat'&&<span className="schedule-badge" data-tone="bad">Lewat jadwal</span>}
          <span className="schedule-badge" data-tone={label.tone}>{label.status}</span>
        </span></span>
      <span className="row-when"><b>{time.format(new Date(item.scheduledAt!))}</b><small>{day.format(new Date(item.scheduledAt!))}</small></span>
    </button><ProofLink item={queue?.get(item.id)}/></li>;})}</ul>}{items.length>12&&<p className="compact-help">+{items.length-12} video lain ada di kalender di bawah.</p>}
  </section>;
}
function ContentCalendar({items,queue,month,setMonth,open,azkaMode=false}:{items:Draft[];queue?:Map<string,QueueItem>;month:Date;setMonth:(date:Date)=>void;open:(draft:Draft)=>void;azkaMode?:boolean}) {
  const year=month.getFullYear(), mon=month.getMonth(); const first=new Date(year,mon,1); const start=(first.getDay()+6)%7; const days=new Date(year,mon+1,0).getDate();
  const byDay=new Map<number,Draft[]>();items.forEach(item=>{const date=new Date(item.scheduledAt!);if(date.getFullYear()===year&&date.getMonth()===mon){const day=date.getDate();byDay.set(day,[...(byDay.get(day)??[]),item])}});
  return <section className="work-card content-calendar"><div className="calendar-head"><div><h2>Kalender konten</h2><p>Klik konten untuk melihat caption dan waktu posting.</p></div><div><button className="btn btn-outline" type="button" aria-label="Bulan sebelumnya" onClick={()=>setMonth(new Date(year,mon-1,1))}>‹</button><b>{month.toLocaleDateString('id-ID',{month:'long',year:'numeric'})}</b><button className="btn btn-outline" type="button" aria-label="Bulan berikutnya" onClick={()=>setMonth(new Date(year,mon+1,1))}>›</button></div></div><div className="calendar-grid">{['Sen','Sel','Rab','Kam','Jum','Sab','Min'].map(day=><b key={day}>{day}</b>)}{Array.from({length:start+days},(_,index)=>{const day=index-start+1;const dayItems=day>0?(byDay.get(day)??[]):[];const today=new Date();const isToday=day>0&&today.getFullYear()===year&&today.getMonth()===mon&&today.getDate()===day;return <div className={'calendar-day '+(day<1?'is-empty':'')+(isToday?' is-today':'')} key={index}>{day>0&&<><strong>{day}</strong>{dayItems.slice(0,5).map(item=>{const label=draftStatusLabel(item,queue?.get(item.id),Date.now(),azkaMode);return <button key={item.id} type="button" className="calendar-item" onClick={()=>open(item)} title={`${item.brief.title} · ${label.overdue&&label.status!=='Jadwal lewat'?'Lewat jadwal · ':''}${label.status}`}><VideoThumb draftId={item.id} title={item.brief.title} productId={item.product?.id}/><span className="calendar-item-title">{item.brief.title}</span><span className="calendar-badge" data-tone={label.overdue?'bad':label.tone}>{label.overdue&&label.status!=='Jadwal lewat'?'Lewat · '+label.short:label.short}</span></button>;})}{dayItems.length>5&&<small>+{dayItems.length-5} lainnya</small>}</>}</div>})}</div></section>;
}
// THE PRODUCT OF A BRIEF: the products already in Asiko (Menu Produk, including those taken from TikTok Shop). Picking one
// fills the topic, the benefit and who it is for from the product's own description (each can still be changed); its
// photo, link and TikTok Shop ID travel with the draft from the product itself.
function BriefProduct({products,privateMode}:{products:Product[];privateMode:boolean}) {
  const [picked,setPicked]=useState<Product>();
  const [photo,setPhoto]=useState<string>();
  const filled=useRef<Record<string,string>>({});
  useEffect(()=>{
    setPhoto(undefined);
    if(!picked||!privateMode)return;
    let live=true;
    fetch('/api/media?product='+encodeURIComponent(picked.id),{cache:'no-store'}).then(r=>r.ok?r.json():undefined)
      .then(data=>{const first=data?.photos?.[0]?.id;if(live&&first)setPhoto('/api/media/'+first);}).catch(()=>undefined);
    return()=>{live=false};
  },[picked,privateMode]);
  function pick(select:HTMLSelectElement){
    const product=products.find(item=>item.id===select.value);
    setPicked(product);
    if(!product||!select.form)return;
    const next=briefFromProduct(product);
    for(const name of ['title','goal','audience'] as const){
      const input=select.form.elements.namedItem(name);
      // A field the owner typed in is kept; an empty one, or one Asiko filled before, takes the product's words.
      if(input instanceof HTMLInputElement&&(!input.value.trim()||input.value===filled.current[name]))input.value=next[name];
    }
    filled.current=next;
  }
  if(!products.length)return <p className="full compact-help">Belum ada produk di Asiko. <Link className="text-link" href="/dashboard/catalog">Tambah produk</Link> di menu Produk, lalu pilih di sini: topik, manfaat, dan sasaran terisi otomatis.</p>;
  return <div className="full brief-product">
    <label>Produk<select name="product" defaultValue="" onChange={event=>pick(event.currentTarget)}><option value="">Pilih produk dari Asiko (opsional)</option>{products.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>
      <span className="compact-help">Topik, manfaat, dan sasaran terisi otomatis dari deskripsi produk. Anda tetap bisa mengubahnya.</span></label>
    {picked&&<div className="brief-product-card">
      {photo?<img src={photo} alt={'Foto '+picked.name}/>:<span className="brief-product-nophoto"><Package size={22}/></span>}
      <div><strong>{picked.name}</strong>
        <span>{photo?'Foto produk dipakai sebagai acuan video dan cover TikTok.':'Belum ada foto produk. Tambahkan di menu Produk agar video dan cover memakai foto ini.'}</span>
        {(picked.shopId||picked.target)&&<span>{picked.shopId&&<>ID TikTok Shop · {picked.shopId}</>}{picked.shopId&&picked.target&&' · '}{picked.target&&safeTarget(picked.target,picked.persona)&&<a className="text-link" href={picked.target} target="_blank" rel="noreferrer">Link produk <ArrowUpRight size={13}/></a>}</span>}
      </div></div>}
  </div>;
}

function Field({label,name,type='text',optional=false,maxLength,defaultValue}: {label:string;name:string;type?:string;optional?:boolean;maxLength?:number;defaultValue?:string}) {
  return <label>{label}<input name={name} type={type} required={!optional} maxLength={maxLength} defaultValue={defaultValue}/></label>;
}


// When the video is posted: the next of the account's posting times (set in Produksi akun), or a date and time the
// person picks for this one video. Times are WIB.
function PostTimeField({mode,setMode,times,taken,settingsHref}:{mode:'auto'|'custom';setMode:(mode:'auto'|'custom')=>void;times:string[];taken:string[];settingsHref?:string}) {
  const next=nextRecommendedSlot(Date.now(),times,taken);
  const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
  return <fieldset className="full post-when"><legend>Waktu posting</legend>
    <label className="check-row"><input type="radio" name="when" value="auto" checked={mode==='auto'} onChange={()=>setMode('auto')}/><span>Jam posting berikutnya · <b>{wib.format(new Date(next))} WIB</b></span></label>
    <label className="check-row"><input type="radio" name="when" value="custom" checked={mode==='custom'} onChange={()=>setMode('custom')}/><span>Pilih tanggal &amp; jam sendiri</span></label>
    {mode==='custom'&&<div className="post-when-pick"><input type="date" name="postDate" min={today} required aria-label="Tanggal posting"/><input type="time" name="postTime" step={60} required defaultValue={times[0]} aria-label="Jam posting (WIB)"/><span className="compact-help">WIB</span></div>}
    <p className="compact-help">Jam posting harian: {times.join(', ')} WIB.{settingsHref&&<> <Link className="text-link" href={settingsHref}>Ubah jam posting</Link></>}</p>
  </fieldset>;
}
