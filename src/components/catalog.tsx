'use client';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { isShop, type Product } from '@/lib/catalog';

export function Catalog({label,persona,category,products,save,generate,admin=false}: {
  label:string;persona:string;category:string;products:Product[];admin?:boolean;
  save:(product:Product)=>Promise<boolean>;generate:(trendingId?:string)=>void;
}) {
  const [editing,setEditing]=useState<Product>();
  const [showEditor,setShowEditor]=useState(false);
  const [trend,setTrend]=useState('');
  const [error,setError]=useState('');
  const [referenceProduct,setReferenceProduct]=useState<Product>();
  const [referenceFiles,setReferenceFiles]=useState<{id:string;name:string;url:string}[]>([]);
  const shop=isShop(persona);
  const total=products.reduce((sum,item)=>sum+item.weight,0);
  useEffect(()=>()=>referenceFiles.forEach(file=>URL.revokeObjectURL(file.url)),[referenceFiles]);
  async function loadReferences(product?:Product){
    setReferenceProduct(product); setReferenceFiles([]); if(!product) return;
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('asko-product-references',1);r.onupgradeneeded=()=>r.result.createObjectStore('files',{keyPath:'id'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)}).catch(()=>undefined);
    if(!db)return; try{const files=await new Promise<{id:string;name:string;file:File}[]>((resolve,reject)=>{const tx=db.transaction('files','readonly');const r=tx.objectStore('files').getAll();r.onsuccess=()=>resolve((r.result??[]).filter((item:{productId?:string})=>item.productId===product.id));r.onerror=()=>reject(r.error)});setReferenceFiles(files.map(file=>({id:file.id,name:file.name,url:URL.createObjectURL(file.file)})))}finally{db.close()}
  }
  async function addReferences(event:ChangeEvent<HTMLInputElement>){
    if(!referenceProduct)return;const picked=[...(event.target.files??[])].filter(file=>['image/jpeg','image/png','image/webp'].includes(file.type));if(!picked.length)return;
    const existing=referenceFiles.length;const allowed=picked.slice(0,Math.max(0,50-existing));if(!allowed.length){setError('Maksimal 50 foto referensi per produk.');return}
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('asko-product-references',1);r.onupgradeneeded=()=>r.result.createObjectStore('files',{keyPath:'id'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});try{const tx=db.transaction('files','readwrite');allowed.forEach(file=>tx.objectStore('files').put({id:crypto.randomUUID(),productId:referenceProduct.id,name:file.name,file}));await new Promise(resolve=>{tx.oncomplete=resolve});await loadReferences(referenceProduct)}finally{db.close()}event.target.value='';
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    const data=new FormData(form);
    const field=(name:string)=>String(data.get(name)??'').trim();
    const name=field('name'),knowledge=field('knowledge'),target=field('target'),shopId=field('shopId'),weight=Number(field('weight'));
    try {
      if(!name || !knowledge || !Number.isInteger(weight) || weight<0 || weight>100) throw Error('Isi nama, pengetahuan produk, dan bobot 0–100.');
      if(target) {
        const url=new URL(target);
        if(url.protocol!=='https:' || url.username || url.password) throw Error('Gunakan URL HTTPS.');
        if(shop && !/(^|\.)(tiktok\.com|tiktokglobalshop\.com|tiktokshop\.com)$/i.test(url.hostname)) throw Error('Gunakan URL produk TikTok Shop.');
      }
      if(shop && ((!target&&!shopId) || (shopId && !/^\d+$/.test(shopId)))) throw Error('Isi ID produk TikTok Shop berupa angka atau URL produk.');
    } catch(cause) {
      return setError(cause instanceof Error ? cause.message : 'Periksa kembali data katalog.');
    }
    if(await save({id:editing?.id??crypto.randomUUID(),persona,category,name,knowledge,target,shopId,weight})) {
      form.reset();setEditing(undefined);setShowEditor(false);setError('');
    }
  }
  return <>
    {!showEditor&&!editing&&<section className="work-card add-product-card"><div><h2>Produk</h2><p>Tambahkan produk agar Asiko bisa membuat konten yang spesifik.</p></div><button type="button" className="btn btn-dark" onClick={()=>setShowEditor(true)}>Tambah produk</button></section>}
    {(showEditor||!!editing)&&<form key={editing?.id??'new'} className="work-card form-grid" onSubmit={submit}>
      <div className="full form-intro"><h2>{editing?'Edit produk':'Tambah produk'}</h2><p>Isi nama dan jelaskan produk atau layanan. Asiko memakai informasi ini untuk caption dan video.</p></div>
      <label>Nama produk<input name="name" defaultValue={editing?.name} maxLength={100} required placeholder="Contoh: Sewa Playbox PS3"/></label>
      <label className="full">Deskripsi produk<textarea name="knowledge" defaultValue={editing?.knowledge} maxLength={1500} required placeholder="Apa yang didapat, manfaat, lokasi, dan cara pesan?"/></label>
      <details className="full"><summary>Pengaturan lanjutan</summary><div className="form-grid"><label>Prioritas rotasi<input name="weight" type="number" min={0} max={100} defaultValue={editing?.weight??1} required/><span className="compact-help">0 = jeda produk ini.</span></label>{shop&&<label>ID TikTok Shop<input name="shopId" inputMode="numeric" defaultValue={editing?.shopId} maxLength={40}/></label>}<label>{shop?'URL produk TikTok Shop':'URL tujuan CTA'}<input name="target" type="url" defaultValue={editing?.target} maxLength={500}/></label></div></details>
      {error&&<p className="full work-notice" role="status">{error}</p>}
      <button className="btn btn-dark">Simpan entri</button>
      {editing&&<button type="button" className="btn btn-outline" onClick={()=>{setEditing(undefined);setShowEditor(false);setError('')}}>Batal</button>}
    </form>}
    <section className="work-card">
      <div className="section-title-row"><div><h2>Produk tersimpan</h2><p>{products.length ? `${products.length} produk siap dipakai.` : 'Belum ada produk.'}</p></div></div>
      {products.length===0&&<p>Belum ada entri untuk persona ini.</p>}
      <ul className="draft-list">{products.map(item=><li key={item.id}><button onClick={()=>{setEditing(item);setShowEditor(true);setError('');void loadReferences(item)}}><span><strong>{item.name}</strong><small>{item.knowledge}</small></span><span>{total?new Intl.NumberFormat('id-ID',{style:'percent',maximumFractionDigits:1}).format(item.weight/total):'0%'} · Edit</span></button></li>)}</ul>
      {referenceProduct&&<div className="reference-panel"><h3>Foto referensi · {referenceFiles.length}/50</h3><p className="compact-help">Foto ini menjadi acuan visual saat membuat video.</p><label className="btn btn-outline reference-add">Tambah foto<input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={addReferences}/></label><div className="reference-grid">{referenceFiles.map(file=><figure key={file.id}><img src={file.url} alt={file.name}/><figcaption>{file.name}</figcaption></figure>)}</div></div>}
    </section>
    {admin&&<details className="work-card"><summary>Simulasi otomasi (admin)</summary><div className="form-grid"><p className="full compact-help">Fitur simulasi untuk pengujian, bukan jalur produksi utama.</p><label>Produk tren<select value={trend} onChange={event=>setTrend(event.target.value)}><option value="">Rotasi produk</option>{products.filter(item=>item.weight>0).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label><button disabled={!total} className="btn btn-outline" onClick={()=>generate(trend||undefined)}>Jalankan simulasi</button></div></details>}
  </>;
}
