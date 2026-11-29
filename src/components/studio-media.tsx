'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { aiTeam } from '@/lib/ai-team';
import { AgentAvatar } from './agent-avatar';
import { renderLocalVideo } from '@/lib/local-video';
import { VideoThumb, type ThumbTone } from './video-thumb';

type Asset = { id: string; kind: 'product' | 'background' | 'video'; target: string; file: File; approved?: boolean };
type Draft = { id: string; brief: {title: string; goal: string; cta: string; duration?:string; resolution?:'360p'|'720p'}; caption: string; scheduledAt?: string; product?: {id: string} };
type Product = { id: string; name: string };
type FlowStatus = { profiles: {id:string;status:string;accounts?:{credits:number;account:string}[]}[]; worker: {running:boolean;configured:boolean;renderer:boolean;busy:boolean;lastError:string|null}; code?:string };
type ProductionJob = { id: string; draftId: string; state: string; error: string | null; creditsEstimated?: number | null; creditsCharged?: number | null;
  billing?: { account?: string; projectUrl?: string; charged?: number | null; estimated?: number } | null };
// Only Flow's own pages are linked from a render's record.
const flowLink = (url?: string) => { try { const u = new URL(url ?? ''); return u.protocol === 'https:' && ['flow.google.com', 'labs.google'].includes(u.hostname) ? u.href : undefined; } catch { return undefined; } };
const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const videoTypes = ['video/mp4', 'video/webm'];
const jobLabels: Record<string,string> = { queued: 'Dalam antrean', claimed: 'Memulai', running: 'Merender di PC', done: 'Video siap', failed: 'Render gagal' };
const jobTones: Record<string,ThumbTone> = { queued: 'plain', claimed: 'warn', running: 'warn', done: 'ok', failed: 'bad' };
const aiWorkers = aiTeam.map(member => [member.name, member.role] as const);
const wib = new Intl.DateTimeFormat('id-ID', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Jakarta'});

async function mediaRequest<T>(privateMode: boolean, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(privateMode ? 'asko-private-media' : 'asko-demo-media', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('assets', {keyPath:'id'});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('assets', mode);
      tx.onabort = () => reject(tx.error);
      const request = run(tx.objectStore('assets'));
      tx.oncomplete = () => resolve(request.result);
    });
  } finally { db.close(); }
}

function Preview({ asset }: { asset: Asset }) {
  const [preview, setPreview] = useState<{file: File; url: string}>();
  useEffect(() => {
    const url = URL.createObjectURL(asset.file);
    setPreview({file:asset.file, url});
    return () => URL.revokeObjectURL(url);
  }, [asset.file]);
  if (preview?.file !== asset.file) return null;
  return <>
    {asset.kind === 'video'
      ? <video controls preload="metadata" src={preview.url} aria-label={asset.file.name} style={{maxWidth:'100%', maxHeight:420}}/>
      // eslint-disable-next-line @next/next/no-img-element
      : <img src={preview.url} alt={asset.file.name} style={{maxWidth:'100%', maxHeight:180}}/>}
    <p><a className="text-link" href={preview.url} download={asset.file.name}>Unduh {asset.kind === 'video' ? 'video' : 'foto asli'}</a></p>
  </>;
}

export function StudioMedia({ review, privateMode, products, drafts }: {
  review: boolean; privateMode: boolean; products: Product[]; drafts: Draft[];
}) {
  const [assets, setAssets] = useState<Asset[]>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<'product' | 'background'>('product');
  const [rendering, setRendering] = useState(false);
  const [flowStatus, setFlowStatus] = useState<FlowStatus>();
  const [jobs, setJobs] = useState<ProductionJob[]>([]);
  const [tiktokReady, setTikTokReady] = useState<boolean>();
  const [queueMessage, setQueueMessage] = useState('');
  const [videoUrls, setVideoUrls] = useState<Record<string,string>>({});

  useEffect(() => {
    let active = true;
    mediaRequest(privateMode, 'readonly', store => store.getAll()).then(items => { if (active) setAssets(items); },
      () => { if (active) setNotice('Penyimpanan media browser tidak dapat dibuka.'); });
    return () => { active = false; };
  }, [privateMode]);

  useEffect(() => () => Object.values(videoUrls).forEach(url => URL.revokeObjectURL(url)), [videoUrls]);

  useEffect(() => {
    if (!review || !privateMode) return;
    let active = true;
    const refresh = async () => {
      try {
        const [flow, jobList, tiktok] = await Promise.all([
          fetch('/api/flow/status', {cache:'no-store'}), fetch('/api/connector/jobs', {cache:'no-store'}),
          fetch('/api/integrations/tiktok/schedule', {cache:'no-store'})]);
        if (!active) return;
        if (flow.ok) setFlowStatus(await flow.json());
        if (jobList.ok) setJobs(await jobList.json());
        setTikTokReady(tiktok.ok ? Boolean((await tiktok.json()).allowPrivate) : false);
      } catch { if (active) setFlowStatus(undefined); }
    };
    void refresh();
    const timer = setInterval(refresh, 7000);
    return () => { active = false; clearInterval(timer); };
  }, [review, privateMode]);

  async function mutate(run: (store: IDBObjectStore) => IDBRequest, message: string) {
    setBusy(true);
    try {
      await mediaRequest(privateMode, 'readwrite', run);
      setAssets(await mediaRequest(privateMode, 'readonly', store => store.getAll()));
      setNotice(message);
      return true;
    } catch {
      setNotice('Perubahan media belum dapat dikonfirmasi. Periksa ruang tersedia atau muat ulang.');
      return false;
    } finally { setBusy(false); }
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!assets || busy || rendering) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const target = String(data.get('target') ?? '');
    const file = data.get('file');
    const types = review ? videoTypes : photoTypes;
    if (!(file instanceof File) || !file.size || !types.includes(file.type) || file.size > (review ? 100 : 10) * 1024 ** 2) {
      return setNotice(review ? 'Pilih MP4 atau WebM maksimal 100 MB.' : 'Pilih JPG, PNG, atau WebP maksimal 10 MB.');
    }
    if ((review && !drafts.some(draft => draft.id === target)) || (!review && kind === 'product' && !products.some(product => product.id === target))) {
      return setNotice(review ? 'Pilih draft yang tersedia.' : 'Pilih produk dari katalog profil.');
    }
    const asset: Asset = {id: review ? `video:${target}` : crypto.randomUUID(), kind: review ? 'video' : kind, target, file};
    if (await mutate(store => store.put(asset), review ? 'Video siap ditinjau.' : 'Foto asli tersimpan.')) form.reset();
  }

  const visible = assets?.filter(asset => review ? asset.kind === 'video' && drafts.some(draft => draft.id === asset.target) : asset.kind !== 'video');
  const backgrounds = (assets ?? []).filter(asset => asset.kind === 'background');

  async function render(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!assets || busy || rendering) return;
    const data = new FormData(event.currentTarget);
    const draft = drafts.find(item => item.id === data.get('draft'));
    if (!draft) return;
    setRendering(true);
    setNotice('Sedang membuat video. Biarkan tab terbuka.');
    try {
      const scenes = [draft.brief.title, draft.brief.goal, draft.brief.cta].map((text, index) => ({
        text, background: backgrounds.find(asset => asset.id === data.get(`scene-${index}`))?.file,
      }));
      const video = await renderLocalVideo(scenes);
      const extension = video.type === 'video/mp4' ? 'mp4' : 'webm';
      const file = new File([video], `asko-${draft.id}.${extension}`, {type:video.type});
      const asset: Asset = {id:`video:${draft.id}`, kind:'video', target:draft.id, file};
      await mutate(store => store.put(asset), 'Video selesai dan siap ditinjau.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Render lokal gagal.');
    } finally { setRendering(false); }
  }

  async function previewVideo(draftId: string) {
    if (videoUrls[draftId]) return;
    try {
      const response = await fetch('/api/integrations/tiktok/schedule?preview=' + encodeURIComponent(draftId), {cache:'no-store'});
      if (!response.ok) throw Error();
      const blob = await response.blob();
      if (!blob.size) throw Error();
      setVideoUrls(current => ({...current, [draftId]: URL.createObjectURL(blob)}));
    } catch { setQueueMessage('Video belum tersedia untuk pratinjau.'); }
  }

  const flowReady = !!flowStatus?.worker?.running && !!flowStatus.worker.renderer;
  const scheduled = drafts.filter(draft => draft.scheduledAt);
  const credits = flowStatus?.profiles?.reduce((sum, profile) => sum + (profile.accounts?.filter(account => account.credits > 0).length ?? 0), 0) ?? 0;

  if (review && privateMode) return <>
    <section className="work-card">
      <h2>Produksi otomatis</h2>
      <p role="status" aria-live="polite">{flowStatus === undefined ? 'Memeriksa Flow…' : flowReady ? 'Flow siap · produksi berjalan otomatis' : 'Flow offline · nyalakan PC dan Asiko Connector'}</p>
      {tiktokReady === false && <p role="note">TikTok belum siap untuk posting privat.</p>}
      {flowStatus?.worker?.lastError && <p role="alert"><code>{flowStatus.worker.lastError}</code></p>}
      {queueMessage && <p role="status">{queueMessage}</p>}
      <p className="compact-help">{credits} akun Flow punya kredit · video dirender saat PC menyala.</p>
    </section>
    <section className="work-card ai-team-card"><div className="section-title-row"><div><h2>Tim AI Asiko</h2><p>Karyawan AI bekerja berurutan dari brief sampai posting.</p></div><span className={'pill '+(flowReady?'pill-ok':'pill-bad')}>{flowReady?'PC aktif':'PC offline'}</span></div><div className="ai-team-grid">{aiWorkers.map(([name,role],index)=>{const active=index===0||jobs.some(job=>job.state==='running');const done=jobs.some(job=>job.state==='done')&&index<5;return <div className="ai-worker" data-active={active&&!done} key={name}><AgentAvatar name={name}/><div><strong>{name}</strong><small>{role}</small></div><b>{done?'Selesai':active?'Bekerja':'Menunggu'}</b></div>})}</div></section>
    <section className="work-card">
      <h2>Hasil & jadwal</h2>
      {!scheduled.length && <p>Belum ada video terjadwal. <a className="text-link" href="/dashboard/brief">Buat briefing</a> untuk memulai.</p>}
      {scheduled.map(draft => {
        const job = jobs.find(item => item.draftId === draft.id);
        const state = job?.state;
        return <article className="result" key={draft.id}>
          <VideoThumb draftId={draft.id} title={draft.brief.title} productId={draft.product?.id}
            status={job ? jobLabels[job.state] ?? job.state : 'Menunggu antrean'} tone={state ? jobTones[state] ?? 'plain' : 'plain'}
            rendering={state === 'running' || state === 'claimed'} playable={state === 'done'} video={videoUrls[draft.id]}
            onPlay={state === 'done' ? () => void previewVideo(draft.id) : undefined}/>
          <div className="result-body">
            <h3>{draft.brief.title}</h3>
            <div className="btn-row"><span className={'pill '+(state==='done'?'pill-ok':state==='failed'?'pill-bad':state?'pill-warn':'')}>{job ? jobLabels[job.state] ?? job.state : 'Menunggu antrean'}</span><span className="pill pill-plain">{draft.brief.duration} detik · {draft.brief.resolution ?? '720p'}</span></div>
            <p className="compact-help">Tayang {wib.format(new Date(draft.scheduledAt!))} WIB · privat</p>
            <p className="result-caption">{draft.caption}</p>
            {job?.billing?.account && <p className="compact-help">Kredit Flow dari <b>{job.billing.account}</b>{Number.isFinite(job.creditsCharged ?? job.billing.charged) ? ` · ${job.creditsCharged ?? job.billing.charged} kredit` : ''}{flowLink(job.billing.projectUrl) && <> · <a className="text-link" href={flowLink(job.billing.projectUrl)} target="_blank" rel="noopener noreferrer">Buka di Flow</a></>}</p>}
            {job?.error && <p role="alert"><code>{job.error}</code></p>}
            {state === 'done' && !videoUrls[draft.id] && <p><button type="button" className="btn btn-outline btn-small" onClick={() => void previewVideo(draft.id)}>Putar video</button></p>}
          </div>
        </article>;
      })}
    </section>
    <details className="work-card">
      <summary>Unggah video manual</summary>
      <p>Unggah hasil render Flow atau MP4 lain ke draft untuk ditinjau.</p>
      <form className="form-grid" onSubmit={upload}>
        <label>Draft<select name="target" required defaultValue=""><option value="">Pilih draft</option>{drafts.map(draft => <option key={draft.id} value={draft.id}>{draft.brief.title}</option>)}</select></label>
        <label>File video<input type="file" name="file" required accept={videoTypes.join(',')}/></label>
        <button className="btn btn-dark" disabled={!assets || busy || rendering || !drafts.length}>Simpan video ke draft</button>
      </form>
      {notice && <p role="status">{notice}</p>}
      {visible?.map(asset => <article className="work-card" key={asset.id}><Preview asset={asset}/></article>)}
    </details>
  </>;

  if (review) return <>
    <section className="work-card">
      <h2>Pratinjau storyboard</h2>
      <p>Buat pratinjau kartu storyboard langsung di browser ini. Render video lewat Google Flow dan posting otomatis ke TikTok diaktifkan oleh admin Asiko untuk akun Anda.</p>
      <form className="form-grid" onSubmit={render}>
        <label>Draft<select name="draft" required defaultValue=""><option value="">Pilih draft</option>{drafts.map(draft => <option key={draft.id} value={draft.id}>{draft.brief.title}</option>)}</select></label>
        {['Pembuka', 'Isi', 'Penutup'].map((label, index) => <label key={label}>Latar {label.toLowerCase()}<select name={`scene-${index}`}>
          <option value="">Tanpa foto latar</option>{backgrounds.map(asset => <option key={asset.id} value={asset.id}>{asset.file.name}</option>)}
        </select></label>)}
        <button className="btn btn-dark" disabled={!assets || busy || rendering || !drafts.length}>{rendering ? 'Sedang merender…' : 'Buat pratinjau'}</button>
      </form>
      {notice && <p role="status">{notice}</p>}
      {visible?.map(asset => <article className="work-card" key={asset.id}><h3>{drafts.find(item => item.id === asset.target)?.brief.title}</h3><Preview asset={asset}/></article>)}
    </section>
  </>;

  return <>
    <section className="work-card">
      <h2>Foto produk dan latar</h2>
      <p>Foto produk dan latar dipakai saat produksi. Media tersimpan di browser ini.</p>
      <form className="form-grid" onSubmit={upload}>
        <label>Jenis foto<select value={kind} onChange={event => setKind(event.target.value === 'background' ? 'background' : 'product')}>
          <option value="product">Foto produk</option><option value="background">Foto latar asli</option>
        </select></label>
        {kind === 'product' && <label>Produk<select name="target" required defaultValue=""><option value="">Pilih produk</option>{products.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>}
        <label>File foto<input type="file" name="file" required accept={photoTypes.join(',')}/></label>
        <button className="btn btn-dark" disabled={!assets || busy || rendering || (kind === 'product' && !products.length)}>Simpan foto</button>
      </form>
      {notice && <p role="status">{notice}</p>}
      {visible?.map(asset => {
        const product = products.find(item => item.id === asset.target);
        return <article className="work-card" key={asset.id}>
          <p>{asset.kind === 'background' ? 'Foto latar asli' : product?.name ?? 'Foto produk tersimpan'}</p>
          <Preview asset={asset}/>
          <button className="btn btn-outline" type="button" disabled={busy || rendering} onClick={() => mutate(store => store.delete(asset.id), 'File dilepas.')}>Lepas file</button>
        </article>;
      })}
    </section>
  </>;
}