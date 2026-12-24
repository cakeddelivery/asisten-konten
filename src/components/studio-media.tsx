'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { VirtualOffice } from './virtual-office';
import type { OfficeStatus } from '@/lib/virtual-office';
import { renderLocalVideo } from '@/lib/local-video';
import { FullscreenVideo, VideoThumb } from './video-thumb';
import { RetryButton, capabilitySummary, failName, nextRefill, pcStateOf, type FlowStatus as PcFlowStatus, type QueueItem } from './pc-status';
import { draftStatusOf } from '@/lib/draft-status';
import { failDetail } from '@/lib/fail-code';
import { flowCreditSummary, flowCreditSummaryText, type FlowCreditProfileLike } from '@/lib/flow-credit-summary';

type Asset = { id: string; kind: 'product' | 'background' | 'video'; target: string; file: File; approved?: boolean };
type Draft = { id: string; brief: {title: string; goal: string; cta: string; duration?:string; resolution?:'360p'|'720p'}; caption: string; scheduledAt?: string; product?: {id: string} };
type Product = { id: string; name: string };
type FlowStatus = { queue?: QueueItem[]; posting?: { ready: boolean; text: string }; profiles: ({id:string;status:string} & FlowCreditProfileLike)[]; worker: {running:boolean;configured:boolean;renderer:boolean;busy:boolean;lastError:string|null;posting?:boolean}; code?:string; azka?: { enabled: boolean; healthy: boolean; detail: string; todayScenes: number; updatedAt: number; dailyCap?: number; estimatedVideosLeft?: number; account?: { aktif: boolean; paket?: string; berlakuSampai?: number } }; machines?: { machine: string; fresh?: boolean }[]; health?: never[] };
type ProductionJob = { id: string; draftId: string; state: string; error: string | null; creditsEstimated?: number | null; creditsCharged?: number | null;
  billing?: { account?: string; projectUrl?: string; charged?: number | null; estimated?: number } | null };
// Only Flow's own pages are linked from a render's record.
const flowLink = (url?: string) => { try { const u = new URL(url ?? ''); return u.protocol === 'https:' && ['flow.google.com', 'labs.google'].includes(u.hostname) ? u.href : undefined; } catch { return undefined; } };
const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const videoTypes = ['video/mp4', 'video/webm'];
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
      ? <FullscreenVideo src={preview.url} ariaLabel={asset.file.name} style={{maxWidth:'100%', maxHeight:420}}/>
      // eslint-disable-next-line @next/next/no-img-element
      : <img src={preview.url} alt={asset.file.name} style={{maxWidth:'100%', maxHeight:180}}/>}
    <p><a className="text-link" href={preview.url} download={asset.file.name}>Unduh {asset.kind === 'video' ? 'video' : 'foto asli'}</a></p>
  </>;
}

export function StudioMedia({ review, privateMode, products, drafts, azkaMode = false }: {
  review: boolean; privateMode: boolean; products: Product[]; drafts: Draft[]; azkaMode?: boolean;
}) {
  const [assets, setAssets] = useState<Asset[]>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<'product' | 'background'>('product');
  const [rendering, setRendering] = useState(false);
  const [flowStatus, setFlowStatus] = useState<FlowStatus>();
  const [jobs, setJobs] = useState<ProductionJob[]>([]);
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
        const draftIds = drafts.filter(draft => draft.scheduledAt).map(draft => draft.id).join(',');
        const [flow, jobList] = await Promise.all([fetch('/api/flow/status', {cache:'no-store'}),
          fetch('/api/connector/jobs' + (draftIds ? '?drafts=' + encodeURIComponent(draftIds) : ''), {cache:'no-store'})]);
        if (!active) return;
        // An offline PC answers 503 with the queue and what blocks production: the office shows that too.
        if (flow.ok || flow.status === 503) setFlowStatus(await flow.json().catch(() => undefined));
        if (jobList.ok) setJobs(await jobList.json());
      } catch { if (active) setFlowStatus(undefined); }
    };
    void refresh();
    const timer = setInterval(refresh, 7000);
    return () => { active = false; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review, privateMode, drafts.map(draft => draft.id).join(',')]);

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

  // Honest readiness: worker running is not Flow ready. Only a fresh profile
  // with a freshly read active balance counts (audit 2026-12-18).
  const azka = azkaMode || flowStatus?.azka?.enabled === true;
  const pcState = pcStateOf(flowStatus as PcFlowStatus | undefined);
  const flowReady = pcState === 'ok' || pcState === 'busy';
  const capabilities = capabilitySummary(flowStatus as PcFlowStatus | undefined, Date.now(), azka);
  const scheduled = drafts.filter(draft => draft.scheduledAt);
  // The shared credit predicate (lib/flow-credit-summary), same numbers as
  // the capability pills above and as Beranda/Settings: deduped per
  // account, fresh machines only, only a freshly read balance counts.
  // This line used to count every window row with any remembered balance,
  // contradicting the pills on the same page (audit 2026-12-19).
  const credit = flowCreditSummary(flowStatus?.profiles);
  const accountLine = flowCreditSummaryText(credit);
  const azkaHeadline = capabilities[0]
    ? `${capabilities[0].label}: ${capabilities[0].text}` : 'Memeriksa azka…';

  if (review && privateMode) return <>
    <section className="work-card">
      <h2>Produksi otomatis</h2>
      <p role="status" aria-live="polite">{azka
        ? (flowStatus === undefined ? 'Memeriksa azka…' : azkaHeadline)
        : flowStatus === undefined ? 'Memeriksa Flow…' : flowReady ? 'Flow siap · produksi berjalan otomatis' : 'Produksi tertahan · ' + capabilities.filter(item => item.tone !== 'ok').map(item => `${item.label}: ${item.text}`).join(' · ')}</p>
      <div className="btn-row">{capabilities.map(item => <span key={item.key} className={'pill ' + (item.tone === 'ok' ? 'pill-ok' : item.tone === 'warn' ? 'pill-warn' : 'pill-bad')}>{item.label}: {item.text}</span>)}</div>
      {flowStatus?.posting && <p role="note" className="compact-help" data-tone={flowStatus.posting.ready ? 'ok' : 'warn'}>{flowStatus.posting.ready ? '✓ ' : '⚠ '}{flowStatus.posting.text}</p>}
      {!azka && flowStatus?.worker?.lastError && !flowReady && <p role="alert" className="compact-help">Kendala terakhir: {failName(flowStatus.worker.lastError)}</p>}
      {queueMessage && <p role="status">{queueMessage}</p>}
      {!azka && <p className="compact-help">{accountLine} · {flowReady ? 'video dirender otomatis sekarang' : 'video dirender begitu hambatan di atas beres (otomatis, tanpa menunggu Anda)'}.</p>}
    </section>
    <VirtualOffice status={flowStatus as OfficeStatus | undefined}/>
    <section className="work-card">
      <h2>Hasil & jadwal</h2>
      {!scheduled.length && <p>Belum ada video terjadwal. <a className="text-link" href="/dashboard/brief">Buat briefing</a> untuk memulai.</p>}
      {scheduled.map(draft => {
        const job = jobs.find(item => item.draftId === draft.id);
        // A failure that spent nothing (no account with enough credit yet, Flow not ready) is retried by itself: it is
        // shown as waiting, with the reason, and no "Coba lagi" that would only fail the same way again.
        const queued = flowStatus?.queue?.find(item => item.draftId === draft.id);
        // Canonical label (lib/draft-status, same as Draft/Jadwal): the
        // queue row wins; the raw job only supplies billing/error. No
        // queue row and no job reads "Status belum terbaca".
        const status = draftStatusOf(queued, job, pcState, azka ? '' : nextRefill(flowStatus as PcFlowStatus | undefined), azka);
        const state = status.state;
        const note = status.source === 'queue' ? status.text : undefined;
        return <article className="result" key={draft.id}>
          <VideoThumb draftId={draft.id} title={draft.brief.title} productId={draft.product?.id}
            status={status.text} tone={status.tone === 'busy' ? 'warn' : status.tone}
            rendering={state === 'rendering' || state === 'running' || state === 'claimed'}
            playable={state === 'ready' || state === 'posted' || state === 'done'} video={videoUrls[draft.id]}
            onPlay={state === 'done' ? () => void previewVideo(draft.id) : undefined}/>
          <div className="result-body">
            <h3>{draft.brief.title}</h3>
            <div className="btn-row"><span className={'pill '+(status.tone==='ok'?'pill-ok':status.tone==='bad'?'pill-bad':'pill-warn')}>{status.text}</span><span className="pill pill-plain">{draft.brief.duration} detik · {draft.brief.resolution ?? '360p'}</span></div>
            <p className="compact-help">Tayang {wib.format(new Date(draft.scheduledAt!))} WIB</p>
            <p className="result-caption">{draft.caption}</p>
            {!azka && job?.billing?.account && <p className="compact-help">Kredit Flow dari <b>{job.billing.account}</b>{Number.isFinite(job.creditsCharged ?? job.billing.charged) ? ` · ${job.creditsCharged ?? job.billing.charged} kredit` : ''}{flowLink(job.billing.projectUrl) && <> · <a className="text-link" href={flowLink(job.billing.projectUrl)} target="_blank" rel="noopener noreferrer">Buka di Flow</a></>}</p>}
            {note && <p role="status" className="compact-help">{note}</p>}
            {status.jobError && !azka && <p role="alert" className="compact-help">Gagal: {failName(status.jobError)}</p>}
            {status.jobError && !azka && failDetail(status.jobError) && <details className="compact-help fail-detail"><summary>Detail teknis</summary><code>{failDetail(status.jobError)}</code></details>}
            {(state === 'failed' || state === 'skipped' || queued?.retry) && <p><RetryButton azkaMode={azka} id={draft.id} title={draft.brief.title} strong/></p>}
            {(state === 'ready' || state === 'posted' || state === 'done') && !videoUrls[draft.id] && <p><button type="button" className="btn btn-outline btn-small" onClick={() => void previewVideo(draft.id)}>Putar video</button></p>}
          </div>
        </article>;
      })}
    </section>
  </>;

  if (review) return <>
    <section className="work-card">
      <h2>{azka ? 'Pratinjau naskah' : 'Pratinjau storyboard'}</h2>
      <p>{azka ? 'Buat pratinjau kartu naskah langsung di browser ini. Video dibuat azka dan diposting otomatis ke TikTok oleh admin Asiko untuk akun Anda.' : 'Buat pratinjau kartu storyboard langsung di browser ini. Render video lewat Google Flow dan posting otomatis ke TikTok diaktifkan oleh admin Asiko untuk akun Anda.'}</p>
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