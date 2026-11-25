import { useEffect, useState, type FormEvent } from 'react';
import { renderLocalVideo } from '@/lib/local-video';

type Asset = { id: string; kind: 'product' | 'background' | 'video'; target: string; file: File; approved?: boolean };
type Draft = { id: string; brief: {title: string; goal: string; cta: string}; caption: string; scheduledAt?: string; product?: {id: string} };
type Product = { id: string; name: string };
const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const videoTypes = ['video/mp4', 'video/webm'];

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
  } finally {
    db.close();
  }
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

  useEffect(() => {
    let active = true;
    mediaRequest(privateMode, 'readonly', store => store.getAll()).then(items => {
      if (active) setAssets(items);
    }, () => {
      if (active) setNotice('Penyimpanan media browser tidak dapat dibuka.');
    });
    return () => { active = false; };
  }, [privateMode]);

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
    } finally {
      setBusy(false);
    }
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
    const asset: Asset = {id: review ? `video:${target}` : crypto.randomUUID(), kind:review ? 'video' : kind, target, file};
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
    } finally {
      setRendering(false);
    }
  }

  return <>
    {review && <section className="work-card">
      <h2>Render storyboard</h2>
      <p>Buat video vertikal 15 detik dari teks draft dan pilihan foto latar. Formatnya MP4 jika didukung browser, atau WebM. Render ulang mengganti video draft dan membuka kembali tinjauan.</p>
      <form className="form-grid" onSubmit={render}>
        <label>Draft<select name="draft" required defaultValue=""><option value="">Pilih draft</option>{drafts.map(draft=><option key={draft.id} value={draft.id}>{draft.brief.title}</option>)}</select></label>
        {['Pembuka', 'Isi', 'Penutup'].map((label, index) => <label key={label}>Latar {label.toLowerCase()}<select name={`scene-${index}`}>
          <option value="">Tanpa foto latar</option>{backgrounds.map(asset=><option key={asset.id} value={asset.id}>{asset.file.name}</option>)}
        </select></label>)}
        <button className="btn btn-dark" disabled={!assets || busy || rendering || !drafts.length}>{rendering ? 'Sedang merender…' : 'Buat video storyboard'}</button>
      </form>
    </section>}
    {review && <section className="work-card">
      <h2>Antrean tayang</h2>
      <p>Draft terjadwal yang sudah lolos tinjauan. Gunakan file MP4 untuk unggah manual di TikTok Studio.</p>
      {drafts.filter(draft => draft.scheduledAt && visible?.some(asset => asset.target === draft.id && asset.approved))
        .sort((a,b)=>a.scheduledAt!.localeCompare(b.scheduledAt!)).map(draft=><p key={draft.id}>
          {draft.brief.title} · {new Date(draft.scheduledAt!).toLocaleString('id-ID', {timeZone:'Asia/Jakarta'})} WIB
        </p>)}
      <a className="text-link" href="https://www.tiktok.com/tiktokstudio/upload" target="_blank" rel="noreferrer">Buka TikTok Studio</a>
    </section>}
    <section className="work-card">
      <h2>{review ? 'Tinjau hasil render' : 'Foto produk dan latar'}</h2>
      <p>{review ? 'Unggah hasil Google Flow atau render lain ke draft untuk meninjau video dan caption.' : 'Tautkan foto ke produk katalog atau simpan foto latar asli untuk digunakan saat menyiapkan footage.'}</p>
      <p>Media tersimpan di browser ini.</p>
      <form className="form-grid" onSubmit={upload}>
        {!review && <label>Jenis foto<select value={kind} onChange={event=>setKind(event.target.value === 'background' ? 'background' : 'product')}>
          <option value="product">Foto produk</option><option value="background">Foto latar asli</option>
        </select></label>}
        {(review || kind === 'product') && <label>{review ? 'Draft' : 'Produk'}<select name="target" required defaultValue="">
          <option value="">{review ? 'Pilih draft' : 'Pilih produk'}</option>
          {review ? drafts.map(draft=><option key={draft.id} value={draft.id}>{draft.brief.title}</option>) : products.map(product=><option key={product.id} value={product.id}>{product.name}</option>)}
        </select></label>}
        <label>{review ? 'File video' : 'File foto'}<input type="file" name="file" required accept={(review ? videoTypes : photoTypes).join(',')}/></label>
        <button className="btn btn-dark" disabled={!assets || busy || rendering || (review ? !drafts.length : kind === 'product' && !products.length)}>{review ? 'Simpan video ke draft' : 'Simpan foto'}</button>
      </form>
      {notice && <p role="status">{notice}</p>}
    </section>
    {visible?.map(asset => {
      const draft = drafts.find(item => item.id === asset.target);
      const product = products.find(item => item.id === asset.target);
      return <article key={asset.id} className="work-card">
        <h2>{draft?.brief.title ?? asset.file.name}</h2>
        <p>{review ? (asset.approved ? 'Lolos tinjauan' : 'Perlu ditinjau') : asset.kind === 'background' ? 'Foto latar asli' : product?.name ?? 'Foto produk tersimpan'}</p>
        <Preview asset={asset}/>
        {draft && <p>{draft.caption}</p>}
        {review && <button className="btn btn-outline" type="button" disabled={busy || rendering} onClick={()=>mutate(store=>store.put({...asset, approved:!asset.approved}), asset.approved ? 'Tinjauan dibuka kembali.' : 'Video ditandai lolos tinjauan.')}>
          {asset.approved ? 'Buka kembali tinjauan' : 'Tandai lolos tinjauan'}
        </button>}{' '}
        <button className="btn btn-outline" type="button" disabled={busy || rendering} onClick={()=>mutate(store=>store.delete(asset.id), 'File dilepas.')}>Lepas file</button>
      </article>;
    })}
  </>;
}
