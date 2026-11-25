'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, CalendarDays, CircleCheck, Clapperboard, ClipboardCheck, Images, LayoutDashboard, LockKeyhole, Network, Settings, Sparkles, Users, Wallet } from 'lucide-react';
import { id } from '@/locales/id';
import { jakartaToUTC, personaCTAs, validateBrief, validateSchedule, type Brief } from '@/lib/domain';
import { plans } from '@/lib/plans';
import { Logo, Empty, Modal } from './ui';
import { Pricing } from './pricing';
import { Catalog } from './catalog';
import { Office } from './office';
import { FlowPool } from './flow-pool';
import { StudioMedia } from './studio-media';
import { catalogLabel, jakartaWeek, nextProduct, type Product } from '@/lib/catalog';

import { workspaceSchema, safeTarget, type WorkspaceData } from '@/lib/workspace-data';

type Draft = { id: string; brief: Brief; caption: string; scheduledAt?: string; product?: Product; automatedAt?: number; trend?: boolean };
type Profile = { name: string; persona: string; category: string; address: string; hours: string };
type Demo = { profile: Profile; drafts: Draft[]; affiliate?: string; products?: Product[]; flowAccounts?: WorkspaceData['flowAccounts'] };
const initial: Demo = {profile: {name: 'Studio Demo', persona: 'SELLER', category: 'Kuliner', address: '', hours: ''}, drafts: []};
const labels: Record<string,string> = { AFFILIATOR: 'Affiliator', SELLER: 'Seller', SERVICE: 'Bisnis jasa', UMKM_OFFLINE: 'UMKM offline' };
const icons = {overview: LayoutDashboard, content: Clapperboard, visual: Images, review: ClipboardCheck, calendar: CalendarDays, office: Network, affiliate: Users, billing: Wallet, settings: Settings};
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
  unconfigured: 'Konfigurasi server belum lengkap',
  disconnected: 'Belum terhubung',
  connected: 'Terhubung',
  expired: 'Koneksi kedaluwarsa',
  unavailable: 'Status tidak dapat dibaca',
};

export function Workspace({section, privateMode, tiktok, tiktokName, tiktokResult}: {
  section: string;
  privateMode: boolean;
  tiktok: keyof typeof tiktokLabels;
  tiktokName?: string;
  tiktokResult?: string;
}) {
  const router = useRouter();
  const [demo, setDemo] = useState<Demo | null>(null);
  const [activeDraft, setActiveDraft] = useState<string>();
  const [caption, setCaption] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('all');
  const version = useRef(0);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [connectingTikTok, setConnectingTikTok] = useState(false);
  const [tiktokConnectError, setTikTokConnectError] = useState(false);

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
      if (!response.ok) throw new Error('TikTok connection unavailable');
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
    setCaption(draft.caption);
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
  const title = section === 'catalog' ? catalogName : section === 'brief' ? 'Briefing baru' : id.menu.find(item => item.href === (section === 'overview' ? '/dashboard' : '/dashboard/'+section))?.label;
  const addButton = <Link href="/dashboard/brief" className="btn btn-dark"><Sparkles size={16}/> Buat briefing</Link>;
  const scheduled = demo?.drafts.filter(draft => draft.scheduledAt) ?? [];
  const draft = demo?.drafts.find(item => item.id === activeDraft);

  async function createBrief(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!demo) return;
    const form = new FormData(event.currentTarget);
    const fields = ['title','goal','audience','tone','duration','restrictions','cadence','cta'] as const;
    const values = Object.fromEntries(fields.map(field => [field, String(form.get(field) ?? '').trim()]));
    const brief = {...values, persona: demo.profile.persona} as Brief;
    const error = validateBrief(brief, demo.drafts.length, plans[0].videos);
    if (error) return setNotice(error);
    const product = products.find(item=>item.id===form.get('product'));
    const next: Draft = {id:crypto.randomUUID(), brief, product, caption:brief.title+' — '+brief.goal+'. '+brief.cta+'. #DibuatDenganAI'};
    if (await save({...demo,drafts:[next,...demo.drafts]})) router.push('/dashboard/content');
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
    const brief: Brief = {title:product.name,persona:product.persona,goal:'Kenalkan '+product.name,audience:'Calon pelanggan '+demo.profile.name,tone:'Ramah',duration:'30',restrictions:'Gunakan informasi dari katalog.',cadence:'Rotasi katalog',cta};
    const next: Draft = {id:crypto.randomUUID(),brief,product,caption:labeledCaption(product.name+' — '+product.knowledge+' '+cta+'.'),scheduledAt:new Date(scheduledAt).toISOString(),automatedAt:now,trend:product.id===trendingId};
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
    if (!caption.trim()) return setNotice('Isi caption sebelum menyimpan jadwal.');
    const weekStart = new Date(date+'T00:00:00Z');
    weekStart.setUTCDate(weekStart.getUTCDate() - (weekStart.getUTCDay()+6)%7);
    const end = weekStart.getTime() + 7*86400000;
    if (scheduled.some(item => {
      const localTime = Date.parse(item.scheduledAt!)+7*3600000;
      return localTime >= weekStart.getTime() && localTime < end;
    })) return setNotice('Paket Free menyediakan satu jadwal per minggu.');
    if (await save({...demo,drafts:demo.drafts.map(item=>item.id===draft.id?{...item,caption:labeledCaption(caption),scheduledAt}:item)})) {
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
    if (await save({...demo,profile})) setNotice('Profil demo tersimpan.');
  }

  return <div className="workspace">
    <aside className="workspace-nav"><Logo/><p className="workspace-label">RUANG KERJA</p>
      <nav aria-label="Navigasi dashboard">{id.menu.map(item=>{
        const Icon=icons[item.icon as keyof typeof icons];
        const current = section==='overview' ? item.href==='/dashboard' : item.href==='/dashboard/'+section;
        return <Link key={item.href} href={item.href} aria-current={current?'page':undefined}><Icon size={18}/>{item.label}</Link>;
      })}<Link href="/dashboard/catalog" aria-current={section==='catalog'?'page':undefined}><Clapperboard size={18}/>{catalogName}</Link></nav>
      <Link href="/" className="workspace-home">Kembali ke beranda <ArrowUpRight size={15}/></Link>
    </aside>
    <main className="workspace-main">
      <div className="work-top"><span className="tag">{privateMode?'Privat':id.demo}</span><Link href="/dashboard/settings#flow-pool">Pool Google Flow</Link><span>{demo?.profile.name} {demo && '· Free'}</span></div>
      <header className="work-heading"><div><h1>{title}</h1><p>{section==='overview'?'Kelola ide, konten, dan jadwal dari satu tempat.':privateMode?'Ruang kerja privat AsKO':'Ruang kerja lokal AsKO'}</p></div>{['overview','content'].includes(section)&&addButton}</header>
      {busy&&<p role="status">Menyimpan…</p>}
      {loadError ? <p role="alert">{notice || 'Ruang kerja gagal dimuat. Coba muat ulang halaman.'}</p> : !demo ? <p role="status">Memuat ruang kerja…</p> : <>
        {notice&&<p role="status" className="work-notice">{notice}</p>}
        {(section==='visual'||section==='review')&&<StudioMedia key={section} review={section==='review'} privateMode={privateMode} products={products} drafts={demo.drafts}/>}
        {section==='overview'&&<>
          <div className="work-stats">
            {[['Briefing dibuat',String(demo.drafts.length)],['Jadwal tersimpan',String(scheduled.length)],['Kuota Free tersisa',String(Math.max(0,plans[0].videos-demo.drafts.length))+' / 3']].map(([label,value])=><article key={label}><span>{label}</span><strong>{value}</strong></article>)}
          </div>
          <section className="work-card"><h2>Mulai dari satu briefing</h2><p>Pilih tujuan, audiens, dan CTA. Demo menyiapkan storyboard dan caption untuk Anda tinjau.</p>{addButton}</section>
          <section className="work-card"><h2>Koneksi akun</h2><p>TikTok · {tiktokLabels[tiktok]}</p><p>Google Flow · {id.disconnected}</p><Link href="/dashboard/settings" className="text-link">Lihat pengaturan <ArrowUpRight size={16}/></Link></section>
        </>}
        {section==='catalog'&&<Catalog key={demo.profile.persona+demo.profile.category} label={catalogName} persona={demo.profile.persona} category={demo.profile.category} products={products} save={product=>save({...demo,products:[...(demo.products??[]).filter(item=>item.id!==product.id),product]})} generate={automate}/>}
        {section==='brief'&&<form onSubmit={createBrief} className="work-card form-grid">
          <p className="full">Persona saat ini <b>{labels[demo.profile.persona]}</b> · <Link className="text-link" href="/dashboard/settings">Ubah profil</Link></p>
          <Field label="Judul konten" name="title" maxLength={100}/><Field label="Tujuan konten" name="goal" maxLength={200}/>
          <Field label="Target audiens" name="audience" maxLength={200}/><Field label="Gaya bahasa" name="tone" maxLength={100}/>
          <label>Durasi<select name="duration" defaultValue="30">{['15','30','60'].map(value=><option key={value} value={value}>{value} detik</option>)}</select></label>
          <label>CTA<select name="cta">{personaCTAs[demo.profile.persona].map(value=><option key={value}>{value}</option>)}</select></label>
          <label>Entri katalog<select name="product"><option value="">Tanpa entri katalog</option>{products.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <Field label="Batasan konten" name="restrictions" maxLength={300}/><Field label="Rencana jadwal" name="cadence" maxLength={150}/>
          <p className="full">Demo menggunakan satu slot kuota untuk setiap storyboard yang dibuat.</p>
          <button className="btn btn-dark" type="submit"><Sparkles size={16}/> Buat storyboard</button>
        </form>}
        {section==='content'&&<section className="work-card">
          <label className="filter">Status <select value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">Semua</option><option value="ready">Siap ditinjau</option><option value="scheduled">Terjadwal</option></select></label>
          <DraftList items={demo.drafts.filter(item=>filter==='all'||(filter==='ready'?!item.scheduledAt:!!item.scheduledAt))} open={openDraft} empty="Belum ada konten untuk status ini."/>
        </section>}
        {section==='schedule'&&<section className="work-card"><h2>Kalender posting · Asia/Jakarta</h2><p>Jadwal ini tersimpan di AsKO. Pengiriman video ke TikTok belum tersedia.</p><DraftList items={[...scheduled].sort((a,b)=>a.scheduledAt!.localeCompare(b.scheduledAt!))} open={openDraft} empty="Belum ada jadwal tersimpan."/></section>}
        {section==='office'&&<Office agents={teams.flatMap(team=>team.agents)} jobs={demo.drafts.flatMap(item=>item.automatedAt?[{id:item.id,title:item.brief.title,created:item.automatedAt,scheduledAt:item.scheduledAt!,trend:item.trend}]:[])}/>}
        {section==='affiliate'&&<section className="work-card"><h2>Program affiliate</h2><p>Komisi satu tingkat dari pembayaran pertama referral yang memenuhi syarat. Komisi ditahan 7 hari dan pencairan mulai Rp100.000.</p>{demo.affiliate?<p>Kode latihan <strong>{demo.affiliate}</strong></p>:<button className="btn btn-dark" onClick={()=>save({...demo,affiliate:'ASKO'+crypto.randomUUID().slice(0,8).toUpperCase()})}>Buat kode demo</button>}<p>Referral, komisi, dan pencairan nyata memerlukan akun produksi.</p></section>}
        {section==='billing'&&<><section className="work-card"><h2>Paket saat ini · Free</h2><p>{demo.drafts.length} dari 3 slot demo digunakan.</p></section><Pricing compact/></>}
        {section==='settings'&&<>
          <form className="work-card form-grid" onSubmit={storeProfile}>
            <h2 className="full">Profil demo</h2><Field label="Nama profil" name="name" defaultValue={demo.profile.name} maxLength={80}/>
            <label>Persona<select name="persona" defaultValue={demo.profile.persona}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
            <label>Kategori UMKM<select name="category" defaultValue={demo.profile.category}><option value="">Pilih kategori</option>{['Kuliner','Fashion','Kecantikan','Kesehatan','Kerajinan','Otomotif','Rumah Tangga','Pendidikan','Hospitality','Retail Lokal','Lainnya'].map(item=><option key={item}>{item}</option>)}</select></label>
            <Field label="Alamat outlet (UMKM)" name="address" defaultValue={demo.profile.address} optional maxLength={200}/>
            <Field label="Jam buka (UMKM)" name="hours" defaultValue={demo.profile.hours} optional maxLength={100}/>
            <p className="full">Zona waktu · Asia/Jakarta</p><button type="submit" className="btn btn-dark">Simpan profil</button>
          </form>
          <FlowPool accounts={demo.flowAccounts ?? []} busy={busy} save={flowAccounts=>save({...demo,flowAccounts})}/>
          <section className="work-card" aria-labelledby="character-models-heading">
            <h2 id="character-models-heading">Model Karakter</h2>
            <p>Simpan beberapa karakter dengan foto referensi untuk menjaga konsistensi wajah di konten profil ini.</p>
            <p><span className="tag"><LockKeyhole size={14} aria-hidden="true"/> Terkunci di paket Free</span></p>
            <Link className="text-link" href="/dashboard/billing">Lihat paket <ArrowUpRight size={16} aria-hidden="true"/></Link>
          </section>
          <section className="work-card">
            <h2>Integrasi</h2>
            <div className="integration-row">
              <div className="integration-label">
                <strong>TikTok</strong>
                <span className="integration-status" data-connected={tiktok === 'connected'}>
                  {tiktok === 'connected' && <CircleCheck size={16} aria-hidden="true"/>}
                  {tiktokLabels[tiktok]}
                </span>
              </div>
            {privateMode && (tiktok === 'disconnected' || tiktok === 'expired' || tiktok === 'connected') &&
              <button className={tiktok === 'connected' ? 'btn' : 'btn btn-dark'} type="button" disabled={connectingTikTok || disconnectingTikTok} onClick={startTikTokConnection}>
                {connectingTikTok ? 'Membuka TikTok…' : tiktok === 'disconnected' ? 'Sambungkan TikTok' : 'Ganti akun'}
              </button>}
            </div>
            {privateMode && hasTikTok && <>
              <p>Akun TikTok · {tiktokName ?? 'Nama akun belum tersedia'}</p>
              <button className="btn" type="button" disabled={connectingTikTok || disconnectingTikTok} onClick={disconnectTikTok}>
                {disconnectingTikTok ? 'Memutuskan sambungan…' : 'Putuskan sambungan'}
              </button>
            </>}
            {disconnectError && <p role="alert">Sambungan TikTok gagal diputuskan. Coba lagi.</p>}
            {tiktokConnectError && <p role="alert">TikTok gagal dibuka. Muat ulang halaman dan coba lagi.</p>}
            {privateMode && tiktokResult === 'cancelled' && <p role="status">Izin TikTok dibatalkan.</p>}
            {privateMode && tiktokResult === 'invalid' && <p role="status">Sesi TikTok tidak valid atau kedaluwarsa. Mulai lagi dari tombol sambungkan.</p>}
            {privateMode && tiktokResult === 'failed' && <p role="status">Koneksi TikTok gagal. Periksa pengaturan Login Kit dan coba lagi.</p>}
            <div className="integration-row">
              <div className="integration-label">
                <strong>Google Flow</strong>
                <span className="integration-status">{id.disconnected}</span>
              </div>
            </div>
          </section>
          <section className="work-card"><h2>Riwayat akses dukungan</h2><p>Belum ada riwayat akses dalam ruang kerja demo.</p></section>
        </>}
      </>}
      {draft&&demo&&<Modal title={draft.brief.title} onClose={()=>{setActiveDraft(undefined);setNotice('')}} wide>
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
            if (!caption.trim()) return setNotice('Caption tidak boleh kosong.');
            if (await save({...demo,drafts:demo.drafts.map(item=>item.id===draft.id?{...item,caption:labeledCaption(caption)}:item)})) { setCaption(labeledCaption(caption)); setNotice('Caption tersimpan.'); }
          }}>Simpan caption</button>
          {draft.scheduledAt?<p className="full">Terjadwal · {wib.format(new Date(draft.scheduledAt))} WIB</p>:<>
            <p className="full">Pilih jadwal demo dalam WIB.</p><Field label="Tanggal" name="date" type="date"/><Field label="Jam" name="time" type="time"/><button className="btn btn-dark" type="submit">Simpan jadwal</button>
          </>}
          {notice&&<p className="full work-notice" role="status">{notice}</p>}
        </form>
      </Modal>}
    </main>
  </div>;
}

function labeledCaption(caption: string) {
  const trimmed = caption.trim();
  return /(?:^|\s)#DibuatDenganAI(?:\s|$)/i.test(trimmed) ? trimmed : trimmed+' #DibuatDenganAI';
}
function DraftList({items,open,empty}: {items:Draft[];open:(item:Draft)=>void;empty:string}) {
  if (!items.length) return <Empty icon={Clapperboard} title={empty} description="Konten yang Anda buat di ruang kerja akan muncul di sini."/>;
  return <ul className="draft-list">{items.map(item=><li key={item.id}><button onClick={()=>open(item)}><span><strong>{item.brief.title}</strong><small>{item.scheduledAt?wib.format(new Date(item.scheduledAt))+' WIB':'Storyboard siap ditinjau'}</small></span><ArrowUpRight size={18}/></button></li>)}</ul>;
}
function Field({label,name,type='text',optional=false,maxLength,defaultValue}: {label:string;name:string;type?:string;optional?:boolean;maxLength?:number;defaultValue?:string}) {
  return <label>{label}<input name={name} type={type} required={!optional} maxLength={maxLength} defaultValue={defaultValue}/></label>;
}

