'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, CalendarDays, CircleCheck, Clapperboard, ClipboardCheck, Images, LayoutDashboard, Network, Settings, Sparkles, Users, Wallet } from 'lucide-react';
import { id } from '@/locales/id';
import { defaultFlowDuration, flowClipDurations, flowMaxClips, jakartaToUTC, nextRecommendedSlot, personaCTAs, validateBrief, validateSchedule, type Brief, flowCreditEstimate } from '@/lib/domain';
import { plans } from '@/lib/plans';
import { Logo, Empty, Modal } from './ui';
import { Pricing } from './pricing';
import { Catalog } from './catalog';
import { Office } from './office';
import { FlowPool, TikTokProductionProfile } from './flow-pool';
import { DurationPicker } from './duration-picker';
import { StudioMedia } from './studio-media';
import { editStyle } from '@/lib/edit-style';
import { cleanCaption, contentCaption } from '@/lib/content-caption';
import { TikTokUpload } from './tiktok-upload';
import { TikTokSchedule } from './tiktok-schedule';
import { catalogLabel, jakartaWeek, nextProduct, type Product } from '@/lib/catalog';

import { workspaceSchema, safeTarget, type WorkspaceData } from '@/lib/workspace-data';

type Draft = { id: string; brief: Brief; caption: string; scheduledAt?: string; tiktokAccountId?: string; direction?: {lines: string[]; product_notes: string}; product?: Product; automatedAt?: number; trend?: boolean };
type Profile = { name: string; persona: string; category: string; address: string; hours: string; voice?: string };
type Demo = { profile: Profile; drafts: Draft[]; plan?: 'FREE'|'BASIC'|'PRO'|'BUSINESS'; affiliate?: string; products?: Product[]; flowAccounts?: WorkspaceData['flowAccounts']; production?: WorkspaceData['production']; productionProfiles?: WorkspaceData['productionProfiles'] };
// voice: who speaks in this account's videos (the character). Stored with the profile, so every draft follows it.
const initial: Demo = {profile: {name: 'Studio Demo', persona: 'SELLER', category: 'Kuliner', address: '', hours: '', voice: 'female'}, drafts: []};
const labels: Record<string,string> = { AFFILIATOR: 'Affiliator', SELLER: 'Seller', SERVICE: 'Bisnis jasa', UMKM_OFFLINE: 'UMKM offline' };
const icons = {overview: LayoutDashboard, content: Clapperboard, visual: Images, review: ClipboardCheck, calendar: CalendarDays, office: Network, affiliate: Users, billing: Wallet, settings: Settings};
// The sidebar shows only the path a user actually walks: set up products, write a brief, watch it get made and posted.
// The other pages (visual, office, affiliate, billing) stay reachable by URL but are not in the way.
const sidebar = [
    { group: 'KERJA', items: [
    { href: '/dashboard', label: 'Ringkasan', icon: 'overview' },
    { href: '/dashboard/brief', label: 'Briefing', icon: 'content' },
    { href: '/dashboard/catalog', label: 'Produk', icon: 'visual' },
    { href: '/dashboard/review', label: 'Produksi', icon: 'review' },
    { href: '/dashboard/schedule', label: 'Jadwal posting', icon: 'calendar' },
  ] },
  { group: 'AKUN', items: [
    { href: '/dashboard/settings', label: 'Akun', icon: 'settings' },
  ] },
];
const teams = [
  {name:'CEO', agents:['CEO Agent']},
  {name:'Research', agents:['Viral Trend Agent']},
  {name:'Creative', agents:['Concept Agent','Script Agent','Visual Prompt Agent']},
  {name:'Production', agents:['Video Agent','Edit Agent']},
  {name:'Distribution', agents:['Scheduler Agent','Publisher Agent']},
  {name:'Analytics', agents:['Insight Agent']},
];
const wib = new Intl.DateTimeFormat('id-ID', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Jakarta'});
const key = 'asko-workspace-demo-v1';

const tiktokLabels = {
  unconfigured: 'Perlu konfigurasi Login Kit TikTok',
  disconnected: 'Belum terhubung',
  connected: 'Terhubung',
  expired: 'Koneksi kedaluwarsa',
  unavailable: 'Status tidak dapat dibaca',
};

export function Workspace({section, privateMode, flowPilot, flowConnectHref, tiktok, tiktokAccount, tiktokAccountId, tiktokAccounts, tiktokSetup, tiktokResult}: {
  section: string;
  privateMode: boolean;
  flowPilot: boolean;
  flowConnectHref?: string;
  tiktok: keyof typeof tiktokLabels;
  tiktokAccount?: {displayName?: string; username?: string; canUpload: boolean; openId?: string}; tiktokAccountId?: string;
  tiktokAccounts?: {openId: string; username?: string; displayName?: string; status: string; active: boolean; canPublish: boolean}[];
  tiktokSetup?: {configured:boolean;missing:string[];redirectIssue?:string;expectedRedirect?:string;callbackPath?:string};
  tiktokResult?: string;
}) {
  const router = useRouter();
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [accountExpanded, setAccountExpanded] = useState(section === 'settings');
  useEffect(() => { if (section === 'settings') setAccountExpanded(true); }, [section]);
  async function switchTikTok(openId: string) {
    if (switchingAccount) return;
    setSwitchingAccount(true);
    try {
      const response = await fetch('/api/integrations/tiktok/accounts', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({openId}) });
      if (!response.ok) throw Error();
      router.refresh();
      setNotice('Akun TikTok aktif diganti.');
    } catch { setNotice('Akun belum bisa diganti. Coba lagi.'); }
    finally { setSwitchingAccount(false); }
  }
  const [demo, setDemo] = useState<Demo | null>(null);
  const [activeDraft, setActiveDraft] = useState<string>();
  const [caption, setCaption] = useState('');
  const [showBriefForm, setShowBriefForm] = useState(false);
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
  const [filter, setFilter] = useState('all');
  const version = useRef(0);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [connectingTikTok, setConnectingTikTok] = useState(false);
  const [tiktokConnectError, setTikTokConnectError] = useState(false);
  const [tiktokConnectMessage, setTikTokConnectMessage] = useState('');
  const [uploadingTikTok, setUploadingTikTok] = useState(false);
  const [flowStatus, setFlowStatus] = useState<{code?:string;production?:{requiresPcOn:boolean;message:string};sessions?:unknown[];worker?:{running:boolean;configured:boolean;renderer:boolean;busy:boolean;lastError:string|null};profiles?:unknown[]}>();

  const hasTikTok = tiktok === 'connected' || tiktok === 'expired';
  const [disconnectingTikTok, setDisconnectingTikTok] = useState(false);
  const [disconnectError, setDisconnectError] = useState(false);

  async function disconnectTikTok() {
    if (!window.confirm('Putuskan sambungan TikTok dari AsKO?')) return;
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
    if (section === 'settings') setAccountExpanded(true);
  }, [section]);

  useEffect(() => {
    const controller = new AbortController();
    if (privateMode) {
      fetch('/dashboard/workspace-data', {cache:'no-store',signal:controller.signal}).then(async response => {
        if (!response.ok) throw Error('Workspace unavailable');
        const snapshot = await response.json();
        version.current = snapshot.version;
        setDemo(workspaceSchema.parse(snapshot.data));
      }).catch(() => { if (!controller.signal.aborted) setLoadError(true); });
      return () => controller.abort();
    }
    function load() {
      try {
        const data = localStorage.getItem(key);
        setDemo(data ? workspaceSchema.parse(JSON.parse(data)) : initial);
      } catch {
        setNotice('Data demo tidak dapat dibaca. Salinan di browser tetap tersedia.');
        setLoadError(true);
      }
    }
    load();
    function sync(event: StorageEvent) { if (event.key === key || event.key === null) load(); }
    window.addEventListener('storage',sync);
    return () => window.removeEventListener('storage',sync);
  }, [privateMode]);
  useEffect(() => {
    if (!privateMode || !flowStatus?.code || flowStatus.code !== 'flow_host_unavailable') return;
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission();
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification('AsKO menunggu PC', {body:'Nyalakan PC dan AsKO Connector agar antrean produksi video dilanjutkan.'});
  }, [privateMode, flowStatus?.code]);
  useEffect(() => {
    if (!privateMode || !('serviceWorker' in navigator)) return;
    let cancelled=false;
    void (async()=>{try{const registration=await navigator.serviceWorker.register('/asko-sw.js'); const r=await fetch('/api/notifications/push'); const v=await r.json(); if(cancelled||!v.publicKey||!('PushManager' in window))return; const permission=Notification.permission==='granted'? 'granted' : await Notification.requestPermission(); if(permission!=='granted')return; let sub=await registration.pushManager.getSubscription(); if(!sub)sub=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:v.publicKey}); await fetch('/api/notifications/push',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(sub)});}catch{ /* Push remains optional; browser status still works. */ }})();
    return ()=>{cancelled=true;};
  }, [privateMode]);
  useEffect(() => {
    if (!privateMode) return;
    let cancelled = false;
    const load = async () => { try { const response = await fetch('/api/flow/status', {cache:'no-store'}); const value = await response.json(); if (!cancelled) setFlowStatus(value); } catch { if (!cancelled) setFlowStatus({code:'flow_host_unavailable'}); } };
    void load(); const timer = setInterval(load, 15000);
    return () => { cancelled = true; clearInterval(timer); };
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
        const response = await fetch('/dashboard/workspace-data', {
          method:'PUT', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({version:version.current,data:valid.data}),
        });
        if (response.status === 409) {
          setNotice('Data berubah di tab lain. Salin perubahan yang belum tersimpan, lalu muat ulang halaman.');
          return false;
        }
        if (!response.ok) throw Error('Write failed');
        const snapshot = await response.json();
        version.current = snapshot.version;
        setDemo(snapshot.data);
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
    setNotice('');
  }
  const catalogName = demo ? catalogLabel(demo.profile.persona,demo.profile.category) : 'Katalog';
  const products = (demo?.products ?? []).filter(item=>item.persona===demo?.profile.persona && (item.persona!=='UMKM_OFFLINE' || item.category===demo.profile.category));
  async function linkProduct(draft:Draft, productId:string) {
    if (!demo) return;
    const product = products.find(item=>item.id===productId && item.persona===draft.brief.persona);
    if (productId && !product) return;
    if (await save({...demo,drafts:demo.drafts.map(item=>item.id===draft.id?{...item,product}:item)})) {
      setNotice(product ? 'Katalog ditautkan ke draft.' : 'Tautan katalog dilepas.');
    }
  }
  const sectionNames:Record<string,string>={overview:'Ringkasan',content:'Briefing',visual:'Pustaka visual',review:'Produksi',schedule:'Jadwal',office:'Virtual office',affiliate:'Affiliate',billing:'Paket & tagihan',settings:'Akun',brief:'Briefing',catalog:'Produk'};
  const title = sectionNames[section] ?? 'AsKO';
  const addButton = <Link href="/dashboard/brief" className="btn btn-dark"><Sparkles size={16}/> Briefing baru</Link>;
  const scheduled = demo?.drafts.filter(draft => draft.scheduledAt) ?? [];
  const [calendarMonth,setCalendarMonth]=useState(()=>new Date());
  const [calendarDraft,setCalendarDraft]=useState<Draft>();
  const draft = demo?.drafts.find(item => item.id === activeDraft);

  async function createBrief(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!demo) return;
    const form = new FormData(event.currentTarget);
    const fields = ['title','goal','audience','tone','restrictions','cadence','cta'] as const;
    const values = Object.fromEntries(fields.map(field => [field, String(form.get(field) ?? '').trim()]));
    if(!values.restrictions)values.restrictions='Tidak ada klaim atau detail di luar informasi produk.';
    if(!values.cadence)values.cadence='Slot rekomendasi berikutnya.';
    const savedProduction=demo.productionProfiles?.find(item=>item.accountId===tiktokAccountId);
    const duration=savedProduction?.duration??String(form.get('duration')||defaultFlowDuration);
    const resolution=savedProduction?.resolution??(form.get('resolution')==='360p'?'360p':'720p');
    const brief = {...values,duration,resolution, persona: demo.profile.persona} as Brief;
    const error = validateBrief(brief, demo.drafts.length, plans[0].videos);
    if (error) return setNotice(error);
    const product = products.find(item=>item.id===form.get('product'));
    let caption = contentCaption(brief,product);
    let direction: Draft['direction'];
    if(privateMode){
      try{
        const response=await fetch('/api/production/caption',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:brief.title,goal:brief.goal,audience:brief.audience,tone:brief.tone,persona:brief.persona,cta:brief.cta,restrictions:brief.restrictions,product:product?{name:product.name,knowledge:product.knowledge,category:product.category}:undefined})});
        const result=await response.json();
        if(response.ok&&typeof result.caption==='string'&&result.caption.trim())caption=result.caption;
        if(response.ok&&result.direction&&Array.isArray(result.direction.lines)&&result.direction.lines.length>=3)direction=result.direction;
      }catch{/* template caption already set */}
    }
    let productionProfiles=demo.productionProfiles??[];
    if(privateMode&&tiktokAccountId&&!savedProduction){
      productionProfiles=[...productionProfiles,{accountId:tiktokAccountId,videosPerDay:1,duration:duration as '10'|'15'|'20'|'25'|'30',resolution:resolution as '360p'|'720p',recommendedTimes:['19:00'],enabled:true}];
    }
    const production=productionProfiles.find(item=>item.accountId===tiktokAccountId);
    const recommended=production?.recommendedTimes??demo.production?.recommendedTimes??['19:00'];
    let scheduledAt=nextRecommendedSlot(Date.now(),recommended,demo.drafts.flatMap(item=>item.scheduledAt?[item.scheduledAt]:[]));
    // Free supports one scheduled post per week; don't bypass that plan limit when selecting the automatic slot.
    if(!privateMode){while(scheduled.some(item=>jakartaWeek(Date.parse(item.scheduledAt!))===jakartaWeek(Date.parse(scheduledAt))))scheduledAt=new Date(Date.parse(scheduledAt)+7*86400000).toISOString();}
    const next: Draft = {id:crypto.randomUUID(), brief, product, caption, scheduledAt, direction, tiktokAccountId: tiktokAccountId || undefined};
    let nextDemo={...demo,drafts:[next,...demo.drafts],productionProfiles};
    if (await save(nextDemo)) {
      setNotice('Brief tersimpan. AsKO mengatur jadwal produksi otomatis.');
      if(privateMode&&tiktokAccountId){
        try{const response=await fetch('/api/production/schedule',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({draftId:next.id})});const result=await response.json();if(!response.ok)throw Error(result.code??'production_schedule_unavailable');nextDemo={...nextDemo,drafts:nextDemo.drafts.map(item=>item.id===next.id?{...item,scheduledAt:result.scheduledAt}:item)};await save(nextDemo);setNotice('Brief tersimpan · produksi masuk antrean · posting privat '+wib.format(new Date(result.scheduledAt))+' WIB.');}
        catch(error){setNotice('Brief dan jadwal tersimpan. Produksi belum masuk antrean: '+(error instanceof Error?error.message:'periksa Flow/TikTok di Pengaturan.'));}
        router.push('/dashboard/review');
      }else router.push('/dashboard/content');
    }
  }

  async function automate(trendingId?: string) {
    if (!demo) return;
    if (demo.drafts.length >= plans[0].videos) return setNotice('Kuota demo habis.');
    const product = nextProduct(products,demo.drafts.flatMap(item=>item.automatedAt && item.product?[item.product.id]:[]),trendingId);
    if (!product) return setNotice('Aktifkan bobot minimal satu entri.');
    const now = Date.now();
    let scheduledAt = now+60*60000;
    while (scheduled.some(item=>jakartaWeek(Date.parse(item.scheduledAt!))===jakartaWeek(scheduledAt))) scheduledAt+=7*86400000;
    const cta = personaCTAs[demo.profile.persona][0];
    const brief: Brief = {title:product.name,persona:product.persona,goal:'Kenalkan '+product.name,audience:'Calon pelanggan '+demo.profile.name,tone:'Ramah',duration:defaultFlowDuration,restrictions:'Gunakan informasi dari katalog.',cadence:'Rotasi katalog',cta};
    const next: Draft = {id:crypto.randomUUID(),brief,product,caption:contentCaption(brief,product),scheduledAt:new Date(scheduledAt).toISOString(),automatedAt:now,trend:product.id===trendingId};
    if (await save({...demo,drafts:[next,...demo.drafts]})) setNotice('Agent menyiapkan '+product.name+' untuk '+wib.format(scheduledAt)+' WIB. Draft tersimpan di AsKO.');
  }

  async function storeSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!demo || !draft) return;
    const fields = new FormData(event.currentTarget);
    const date = String(fields.get('date'));
    const time = String(fields.get('time'));
    const instant = new Date(date+'T'+time+':00+07:00');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time) || !Number.isFinite(instant.getTime()) || new Date(instant.getTime()+7*3600000).toISOString().slice(0,16) !== date+'T'+time) return setNotice('Pilih tanggal dan jam yang valid.');
    const scheduledAt = jakartaToUTC(date,time);
    const error = validateSchedule(scheduledAt, scheduled.map(item=>item.id),Date.now(),draft.id);
    if (error) return setNotice(error);
    if (!cleanCaption(caption)) return setNotice('Isi caption sebelum menyimpan jadwal.');
    const weekStart = new Date(date+'T00:00:00Z');
    weekStart.setUTCDate(weekStart.getUTCDate() - (weekStart.getUTCDay()+6)%7);
    const end = weekStart.getTime() + 7*86400000;
    if (scheduled.some(item => {
      const localTime = Date.parse(item.scheduledAt!)+7*3600000;
      return localTime >= weekStart.getTime() && localTime < end;
    })) return setNotice('Paket Free menyediakan satu jadwal per minggu.');
    if (await save({...demo,drafts:demo.drafts.map(item=>item.id===draft.id?{...item,caption:cleanCaption(caption),scheduledAt}:item)})) {
      setActiveDraft(undefined);
      setNotice('Jadwal demo tersimpan dalam WIB.');
      router.push('/dashboard/schedule');
    }
  }

  async function storeProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!demo) return;
    const fields = new FormData(event.currentTarget);
    const profile = Object.fromEntries(Object.keys(initial.profile).map(field=>[field,String(fields.get(field)??'').trim()])) as Profile;
    if (!profile.name || !labels[profile.persona]) return setNotice('Isi nama dan pilih persona profil.');
    if (profile.persona==='UMKM_OFFLINE' && (!profile.category || !profile.address || !profile.hours)) return setNotice('Profil UMKM membutuhkan kategori, alamat outlet, dan jam buka.');
    // An older profile has no voice yet: it becomes a woman's. The form always sends one from now on.
    if (await save({...demo,profile:{...profile,voice:profile.voice==='male'?'male':'female'}})) setNotice('Profil demo tersimpan.');
  }

  return <div className="workspace">
    <aside className="workspace-nav"><Logo/><p className="workspace-label">RUANG KERJA</p>
      <nav aria-label="Navigasi dashboard">{sidebar.map(group=><div key={group.group}>
        <p className="workspace-label">{group.group}</p>
        {group.items.map(item=>{
          const Icon=icons[item.icon as keyof typeof icons];
          // The briefing form is part of "Produksi & hasil"; the product page is "Produk".
          const current = item.href==='/dashboard' ? section==='overview'
            : item.href==='/dashboard/catalog' ? section==='catalog'
            : item.href==='/dashboard/review' ? section==='review'
            : item.href==='/dashboard/'+section;
          if(item.href==='/dashboard/settings') return <div key={item.href} className="sidebar-account-group"><button type="button" className="sidebar-expand" aria-expanded={accountExpanded} onClick={()=>setAccountExpanded(value=>!value)}><Icon size={18}/><span>{item.label}</span><span aria-hidden="true">{accountExpanded?'−':'+'}</span></button>{accountExpanded&&<div className="sidebar-submenu"><Link href="/dashboard/settings#tiktok-accounts-heading">TikTok</Link><Link href="/dashboard/settings#account-production-heading">Produksi akun</Link><Link href="/dashboard/settings#flow-pool">Google Flow</Link><Link href="/dashboard/settings#general-settings">Umum</Link></div>}</div>;
          return <Link key={item.href} href={item.href} aria-current={current?'page':undefined}><Icon size={18}/>{item.label}</Link>;
        })}</div>)}</nav>
      <Link href="/" className="workspace-home">Kembali ke beranda <ArrowUpRight size={15}/></Link>
      {privateMode && <form method="post" action="/api/auth/logout"><button type="submit" className="workspace-home workspace-logout">Keluar</button></form>}
    </aside>
    <main className="workspace-main">
      <div className="work-top"><span className="tag">{privateMode?'Privat':id.demo}</span><Link href="/dashboard/settings">Akun & pengaturan</Link><span>{demo?.profile.name} {demo && `· ${plans.find(plan=>plan.id===demo.plan)?.name??'Free'}`}</span></div>
      <header className="work-heading"><div><h1>{title}</h1><p>{section==='overview'?'Semua pekerjaan Anda di satu tempat.':section==='catalog'?'Produk yang dipakai AsKO.':section==='brief'?'Isi singkat, lalu AsKO mengerjakan sisanya.':section==='review'?'Pantau produksi dan lihat hasil video.':section==='schedule'?'Video yang akan diposting.':privateMode?'Ruang kerja privat AsKO':'Ruang kerja lokal AsKO'}</p></div>{['overview','content'].includes(section)&&addButton}</header>
      {privateMode && <section className="work-card compact-status" role="status" aria-live="polite"><strong>{flowStatus?.code === 'flow_host_unavailable' ? '● PC / Connector offline' : '● PC siap · produksi otomatis'}</strong><details><summary>Info PC</summary><p>{flowStatus?.production?.message ?? 'Produksi perlu PC dan AsKO Connector menyala. Antrean dilanjutkan setelah PC aktif.'}</p></details>{flowStatus?.code === 'flow_host_unavailable'&&<Link className="text-link" href="/dashboard/settings#flow-pool">Periksa connector</Link>}</section>}
      {busy&&<p role="status">Menyimpan…</p>}
      {loadError ? <p role="alert">{notice || 'Ruang kerja gagal dimuat. Coba muat ulang halaman.'}</p> : !demo ? <p role="status">Memuat ruang kerja…</p> : <>
        {notice&&<p role="status" className="work-notice">{notice}</p>}
        {section==='review' && <StudioMedia key={section} review={section==='review'} privateMode={privateMode} products={products} drafts={demo.drafts}/>}
        {section==='overview'&&<>
          <div className="work-stats">
            {[['Video dibuat',String(demo.drafts.length)],['Terjadwal',String(scheduled.length)],['Produk',(demo.products??[]).length?String((demo.products??[]).length):'Belum ada']].map(([label,value])=><article key={label}><span>{label}</span><strong>{value}</strong></article>)}
          </div>
          {!(demo.products??[]).length&&<section className="work-card"><h2>1 · Lengkapi produk dulu</h2><p>Caption dan video dibuat dari deskripsi produk. Tanpa produk, hasilnya generik.</p><Link href="/dashboard/catalog" className="btn btn-dark">Tambah produk</Link></section>}
          <section className="work-card"><h2>{(demo.products??[]).length?'1':'2'} · Tulis briefing</h2><p>Cukup isi topik, manfaat, dan untuk siapa. Sisanya otomatis.</p>{addButton}</section>
          <section className="work-card"><h2>{(demo.products??[]).length?'2':'3'} · Lihat hasil</h2><p>AsKO menulis caption, merender, mengedit, lalu memposting privat sesuai jadwal.</p><Link href="/dashboard/review" className="btn btn-dark">Buka produksi & hasil</Link></section>
          <section className="work-card"><h2>Status akun</h2><p>TikTok {privateMode&&tiktokAccount?.username?<b>@{tiktokAccount.username}</b>:tiktokLabels[tiktok]} · Flow {flowStatus?.code==='flow_host_unavailable'?'offline':'siap'}</p><Link href="/dashboard/settings" className="text-link">Kelola akun <ArrowUpRight size={16}/></Link></section>
        </>}
        {section==='catalog'&&<Catalog key={demo.profile.persona+demo.profile.category} label={catalogName} persona={demo.profile.persona} category={demo.profile.category} products={products} save={product=>save({...demo,products:[...(demo.products??[]).filter(item=>item.id!==product.id),product]})} generate={automate}/>}
        {section==='brief'&&!showBriefForm&&<section className="work-card add-product-card"><div><h2>Buat briefing</h2><p>Isi beberapa hal penting. AsKO akan membuat dan menjadwalkan konten.</p></div><button type="button" className="btn btn-dark" onClick={()=>setShowBriefForm(true)}>Buat briefing</button></section>}
        {section==='brief'&&showBriefForm&&<form onSubmit={createBrief} className="work-card form-grid">
          {privateMode&&tiktokAccountId&&<p className="full compact-help">Akun aktif: <strong>@{tiktokAccount?.username??'TikTok'}</strong> · AsKO mengatur kualitas dan jadwal dari menu Akun.</p>}
          {!privateMode&&<p className="full compact-help">Persona <b>{labels[demo.profile.persona]}</b> · <Link className="text-link" href="/dashboard/settings">Ubah akun</Link></p>}
          <Field label="Topik atau nama produk" name="title" maxLength={100}/>
          <Field label="Manfaat utama untuk pelanggan" name="goal" maxLength={200}/>
          <Field label="Untuk siapa?" name="audience" maxLength={200}/>
          <label>Produk <span className="compact-help">(opsional)</span><select name="product"><option value="">Pilih produk</option>{products.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <details className="full"><summary>Lanjutan</summary><div className="form-grid"><Field label="Gaya penyampaian" name="tone" defaultValue="Santai, natural, dan meyakinkan" maxLength={100}/><label>Ajakan<select name="cta">{personaCTAs[demo.profile.persona].map(value=><option key={value}>{value}</option>)}</select></label><Field label="Hal yang harus dihindari" name="restrictions" optional defaultValue="Tidak ada batasan khusus." maxLength={300}/><Field label="Catatan" name="cadence" optional defaultValue="Slot berikutnya" maxLength={150}/>{(!privateMode||!tiktokAccountId)&&<DurationPicker/>}</div></details>
          <p className="full compact-help">AsKO membuat caption, video, editing, dan posting privat otomatis.</p>
          <button className="btn btn-dark" type="submit"><Sparkles size={16}/> Mulai produksi</button><button className="btn btn-outline" type="button" onClick={()=>setShowBriefForm(false)}>Batal</button>
        </form>}
        {section==='content'&&<section className="work-card">
          <label className="filter">Status <select value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">Semua</option><option value="ready">Siap ditinjau</option><option value="scheduled">Terjadwal</option></select></label>
          <DraftList items={demo.drafts.filter(item=>filter==='all'||(filter==='ready'?!item.scheduledAt:!!item.scheduledAt))} open={openDraft} empty="Belum ada konten untuk status ini."/>
        </section>}
        {section==='schedule'&&<ContentCalendar items={scheduled} month={calendarMonth} setMonth={setCalendarMonth} open={setCalendarDraft}/>} 
        {section==='office'&&<Office agents={teams.flatMap(team=>team.agents)} jobs={demo.drafts.flatMap(item=>item.automatedAt?[{id:item.id,title:item.brief.title,created:item.automatedAt,scheduledAt:item.scheduledAt!,trend:item.trend}]:[])}/>}
        {section==='affiliate'&&<section className="work-card"><h2>Program affiliate</h2><p>Komisi satu tingkat dari pembayaran pertama referral yang memenuhi syarat. Komisi ditahan 7 hari dan pencairan mulai Rp100.000.</p>{demo.affiliate?<p>Kode latihan <strong>{demo.affiliate}</strong></p>:<button className="btn btn-dark" onClick={()=>save({...demo,affiliate:'ASKO'+crypto.randomUUID().slice(0,8).toUpperCase()})}>Buat kode demo</button>}<p>Referral, komisi, dan pencairan nyata memerlukan akun produksi.</p></section>}
        {section==='billing'&&<><section className="work-card"><h2>Paket saat ini · {plans.find(plan=>plan.id===demo.plan)?.name??'Free'}</h2><p>{demo.drafts.length} konten tersimpan.</p></section><Pricing compact/></>}
      {section==='settings'&&<div className="settings-stack">
          <section className="work-card" aria-labelledby="tiktok-accounts-heading">
            <h2 id="tiktok-accounts-heading">Akun TikTok</h2>
            <p className="compact-help">Setiap akun punya profil produksi, jadwal, dan riwayat posting sendiri.</p>
            {privateMode && (tiktokAccounts?.length ?? 0) > 0 && <label className="account-switcher">Akun aktif<select value={tiktokAccounts?.find(item=>item.active)?.openId??''} disabled={switchingAccount} onChange={event=>void switchTikTok(event.target.value)}>{tiktokAccounts!.map(item=><option key={item.openId} value={item.openId}>@{item.username ?? item.displayName ?? 'akun'}{item.status === 'expired' ? ' · kedaluwarsa' : ''}</option>)}</select></label>}
            {privateMode && tiktokAccount && <p className="compact-help">Aktif: <strong>@{tiktokAccount.username ?? 'tanpa username'}</strong>{tiktokAccount.displayName && <> · {tiktokAccount.displayName}</>}</p>}
            {privateMode && <p><button className={tiktok === 'connected' ? 'btn btn-outline' : 'btn btn-dark'} type="button" disabled={connectingTikTok || disconnectingTikTok || uploadingTikTok || switchingAccount} onClick={startTikTokConnection}>
              {connectingTikTok ? 'Memeriksa koneksi TikTok…' : tiktok === 'disconnected' ? 'Sambungkan TikTok' : 'Tambah / ganti akun'}</button>{' '}
              {hasTikTok && <button className="btn btn-outline" type="button" disabled={connectingTikTok || disconnectingTikTok || uploadingTikTok || switchingAccount} onClick={disconnectTikTok}>
                {disconnectingTikTok ? 'Memutuskan sambungan…' : 'Lepas akun ini'}</button>}</p>}
            {privateMode && tiktok==='unconfigured' && <details className="work-notice"><summary>Perlu langkah pengelola</summary>
              <p>TikTok Web memerlukan HTTPS dan URI yang terdaftar di Developer Portal.</p>
              {tiktokSetup?.expectedRedirect&&<p>Callback: <code>{tiktokSetup.expectedRedirect}</code></p>}
              {tiktokSetup?.missing?.length ? <p>Belum diisi: <code>{tiktokSetup.missing.join(', ')}</code></p>:null}
              <p><a className="text-link" href="https://developers.tiktok.com/" target="_blank" rel="noreferrer">TikTok Developer ↗</a> · <a className="text-link" href="https://developers.tiktok.com/doc/login-kit-web" target="_blank" rel="noreferrer">Panduan Login Kit ↗</a></p>
            </details>}
            {privateMode && tiktok === 'connected' && !tiktokAccount?.canUpload && <p>Sambungkan ulang TikTok untuk memberi izin profil dan unggah video.</p>}
            {tiktokConnectError && <p role="alert">{tiktokConnectMessage || 'TikTok gagal dibuka. Muat ulang halaman dan coba lagi.'}</p>}
            {privateMode && tiktokResult === 'cancelled' && <p role="status">Izin TikTok dibatalkan.</p>}
            {privateMode && tiktokResult === 'invalid' && <p role="status">Sesi TikTok tidak valid atau kedaluwarsa. Mulai lagi dari tombol sambungkan.</p>}
            {privateMode && tiktokResult === 'failed' && <p role="status">Koneksi TikTok gagal. Periksa pengaturan Login Kit dan coba lagi.</p>}
            {disconnectError && <p role="alert">Sambungan TikTok gagal diputuskan. Coba lagi.</p>}
          </section>
          {privateMode && tiktokAccountId && <section className="work-card" aria-labelledby="account-production-heading">
            <h2 id="account-production-heading">Produksi akun ini</h2>
            <p className="compact-help">Atur jumlah posting, durasi, dan resolusi. AsKO mengerjakan sisanya otomatis.</p>
            <TikTokProductionProfile accountId={tiktokAccountId}
              current={demo.productionProfiles?.find(item => item.accountId === tiktokAccountId)}
              save={profile => save({...demo, productionProfiles: [...(demo.productionProfiles ?? []).filter(item => item.accountId !== profile.accountId), profile]})}/>
          </section>}
          {privateMode && <details className="work-card"><summary>Pengaturan lanjutan akun</summary>
            <p>Kirim MP4 sendiri ke kotak masuk akun aktif, atau jadwalkan posting privat tanpa antrean otomatis.</p>
            <TikTokUpload canUpload={tiktok === 'connected' && !!tiktokAccount?.canUpload}
              disabled={connectingTikTok || disconnectingTikTok} onBusy={setUploadingTikTok}/>
            <TikTokSchedule/>
          </details>}
          <details id="general-settings" className="work-card"><summary>Pengaturan umum · berlaku untuk semua akun</summary>
          <p className="compact-help">Profil bisnis, karakter, dan pool Google Flow dipakai bersama oleh semua akun TikTok.</p>
          <form className="form-grid" onSubmit={storeProfile}>
            <h2 className="full">Profil</h2><Field label="Nama profil" name="name" defaultValue={demo.profile.name} maxLength={80}/>
            <label>Persona<select name="persona" defaultValue={demo.profile.persona}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
            <label>Kategori UMKM<select name="category" defaultValue={demo.profile.category}><option value="">Pilih kategori</option>{['Kuliner','Fashion','Kecantikan','Kesehatan','Kerajinan','Otomotif','Rumah Tangga','Pendidikan','Hospitality','Retail Lokal','Lainnya'].map(item=><option key={item}>{item}</option>)}</select></label>
            <label>Karakter & suara video<select name="voice" defaultValue={demo.profile.voice||'female'}><option value="female">Perempuan</option><option value="male">Laki-laki</option></select></label>
            <Field label="Alamat outlet (UMKM)" name="address" defaultValue={demo.profile.address} optional maxLength={200}/>
            <Field label="Jam buka (UMKM)" name="hours" defaultValue={demo.profile.hours} optional maxLength={100}/>
            <p className="full">Zona waktu · Asia/Jakarta</p><button type="submit" className="btn btn-dark">Simpan profil</button>
          </form>
          <FlowPool accounts={demo.flowAccounts ?? []} busy={busy} connectHref={flowConnectHref}
            save={flowAccounts=>save({...demo,flowAccounts})}/>
          <div className="integration-row">
            <div className="integration-label"><strong>Google Flow</strong>
              <span className="integration-status">{flowPilot ? 'Penghubung lokal dikonfigurasi' : 'Penghubung belum aktif'}</span></div>
          </div>
          {privateMode&&<p className="compact-help">Produksi memerlukan PC dan AsKO Connector menyala.</p>}
          </details>
          <details className="work-card"><summary>Model karakter · Paket berbayar</summary><p>Karakter dengan foto referensi menjaga konsistensi wajah antarvideo.</p><Link className="text-link" href="/dashboard/billing">Lihat paket <ArrowUpRight size={16} aria-hidden="true"/></Link></details>
          <details className="work-card"><summary>Riwayat akses dukungan</summary><p>Belum ada aktivitas.</p></details>
        </div>}
      </>}
      {draft&&demo&&<Modal title={draft.brief.title} onClose={()=>{setActiveDraft(undefined);setNotice('');setManualCopy(undefined)}} wide>
        <p><Link className="text-link" href="/dashboard/review" onClick={()=>setActiveDraft(undefined)}>Buka Ruang Tinjau <ArrowUpRight size={16} aria-hidden="true"/></Link></p>
        <div className="draft-preview"><span className="tag">{id.ai}</span><h3>Storyboard demo · {draft.brief.duration} detik</h3><ol><li>Hook · Perkenalkan {draft.brief.title} dengan gaya {draft.brief.tone.toLowerCase()}.</li><li>Isi · Sampaikan tujuan “{draft.brief.goal}” kepada {draft.brief.audience}.</li><li>Penutup · Arahkan penonton ke {draft.brief.cta}.</li></ol><p>Batasan · {draft.brief.restrictions}</p></div>
        {draft.product&&<div className="draft-preview"><strong>{draft.product.name}</strong><p>{draft.product.knowledge}</p>{draft.product.shopId&&<p>ID TikTok Shop · {draft.product.shopId}</p>}{draft.product.target&&safeTarget(draft.product.target,draft.product.persona)&&<a className="text-link" href={draft.product.target} target="_blank" rel="noreferrer">Buka tujuan CTA <ArrowUpRight size={15}/></a>}</div>}
        <form className="form-grid" onSubmit={event=>{
          event.preventDefault();
          linkProduct(draft,String(new FormData(event.currentTarget).get('product')??''));
        }}>
          <label>Entri katalog<select key={draft.product?.id??'none'} name="product" defaultValue={draft.product?.id??''}>
            <option value="">Tanpa entri katalog</option>
            {draft.product&&!products.some(item=>item.id===draft.product?.id)&&<option value={draft.product.id} disabled>{draft.product.name} · tersimpan di draft</option>}
            {products.filter(item=>item.persona===draft.brief.persona).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <button className="btn btn-outline">Simpan tautan katalog</button>
        </form>
        <form className="form-grid" onSubmit={storeSchedule}>
          <label className="full">Caption<textarea value={caption} maxLength={1800} required onChange={event=>setCaption(event.target.value)}/></label>
          <button type="button" className="btn btn-outline" onClick={async ()=>{
            if (!cleanCaption(caption)) return setNotice('Caption tidak boleh kosong.');
            if (await save({...demo,drafts:demo.drafts.map(item=>item.id===draft.id?{...item,caption:cleanCaption(caption)}:item)})) { setCaption(cleanCaption(caption)); setNotice('Caption tersimpan.'); }
          }}>Simpan caption</button>
          <button type="button" className="btn btn-outline" disabled={!cleanCaption(caption)}
            onClick={() => void copyDraftText(cleanCaption(caption), 'Caption')}>Salin caption</button>
          <button type="button" className="btn btn-outline"
            onClick={() => void copyDraftText(videoPrompt(draft), 'Prompt video')}>Salin prompt video</button>
          <a className="btn btn-outline" href="https://labs.google/fx/tools/flow" target="_blank" rel="noopener noreferrer">Buka Google Flow</a>
          <p className="full">Pilih Omni Flash 1.2 di Flow. Video {draft.brief.duration} detik dirender dalam {flowMaxClips} klip paling banyak (3 sambungan), masing-masing 3–10 detik, dengan resolusi {draft.brief.resolution ?? '720p'}; estimasi {flowCreditEstimate(draft.brief.duration, draft.brief.resolution ?? '720p')} kredit Flow. Hook tampil di detik pertama.</p>
          {draft.scheduledAt?<p className="full">Terjadwal · {wib.format(new Date(draft.scheduledAt))} WIB</p>:<>
            <p className="full">Pilih jadwal demo dalam WIB.</p><Field label="Tanggal" name="date" type="date"/><Field label="Jam" name="time" type="time"/><button className="btn btn-dark" type="submit">Simpan jadwal</button>
          </>}
          {manualCopy && <label className="full">{manualCopy.label}<textarea readOnly value={manualCopy.value} onFocus={event => event.target.select()}/></label>}
          {notice&&<p className="full work-notice" role="status">{notice}</p>}
        </form>
      </Modal>}
      {calendarDraft&&<Modal title={calendarDraft.brief.title} onClose={()=>setCalendarDraft(undefined)} wide><div className="draft-preview"><strong>Jadwal posting</strong><p>{calendarDraft.scheduledAt&&wib.format(new Date(calendarDraft.scheduledAt))} WIB</p><p className="caption-preview">{calendarDraft.caption}</p><p>Video dibuat dan diposting privat otomatis.</p></div></Modal>}
    </main>
  </div>;
}

function flowPromptDuration(duration: string) {
  return Number(flowClipDurations.find(seconds => seconds === duration) ?? defaultFlowDuration);
}

function videoPrompt({ brief, product }: Draft) {
  const spokenOnly = cleanCaption;
  return JSON.stringify({
    durasiTargetDetik: flowPromptDuration(brief.duration),
    jumlahKlipMaksimal: flowMaxClips,
    resolusi: brief.resolution ?? '720p',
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

function DraftList({items,open,empty}: {items:Draft[];open:(item:Draft)=>void;empty:string}) {
  if (!items.length) return <Empty icon={Clapperboard} title={empty} description="Konten yang Anda buat di ruang kerja akan muncul di sini."/>;
  return <ul className="draft-list">{items.map(item=><li key={item.id}><button onClick={()=>open(item)}><span><strong>{item.brief.title}</strong><small>{item.scheduledAt?wib.format(new Date(item.scheduledAt))+' WIB':'Storyboard siap ditinjau'}</small></span><ArrowUpRight size={18}/></button></li>)}</ul>;
}
function ContentCalendar({items,month,setMonth,open}:{items:Draft[];month:Date;setMonth:(date:Date)=>void;open:(draft:Draft)=>void}) {
  const year=month.getFullYear(), mon=month.getMonth(); const first=new Date(year,mon,1); const start=(first.getDay()+6)%7; const days=new Date(year,mon+1,0).getDate();
  const byDay=new Map<number,Draft[]>();items.forEach(item=>{const date=new Date(item.scheduledAt!);if(date.getFullYear()===year&&date.getMonth()===mon){const day=date.getDate();byDay.set(day,[...(byDay.get(day)??[]),item].slice(0,5))}});
  return <section className="work-card content-calendar"><div className="calendar-head"><div><h2>Kalender konten</h2><p>Klik konten untuk melihat caption dan waktu posting.</p></div><div><button className="btn btn-outline" type="button" onClick={()=>setMonth(new Date(year,mon-1,1))}>‹</button>{' '}<b>{month.toLocaleDateString('id-ID',{month:'long',year:'numeric'})}</b>{' '}<button className="btn btn-outline" type="button" onClick={()=>setMonth(new Date(year,mon+1,1))}>›</button></div></div><div className="calendar-grid">{['Sen','Sel','Rab','Kam','Jum','Sab','Min'].map(day=><b key={day}>{day}</b>)}{Array.from({length:start+days},(_,index)=>{const day=index-start+1;const dayItems=day>0?(byDay.get(day)??[]):[];return <div className={'calendar-day '+(day<1?'is-empty':'')} key={index}>{day>0&&<><strong>{day}</strong>{dayItems.map(item=><button key={item.id} type="button" className="calendar-item" onClick={()=>open(item)}>{item.brief.title}</button>)}{(byDay.get(day)?.length??0)>5&&<small>+ lainnya</small>}</>}</div>})}</div></section>;
}
function Field({label,name,type='text',optional=false,maxLength,defaultValue}: {label:string;name:string;type?:string;optional?:boolean;maxLength?:number;defaultValue?:string}) {
  return <label>{label}<input name={name} type={type} required={!optional} maxLength={maxLength} defaultValue={defaultValue}/></label>;
}

