'use client';
import { useState, type FormEvent } from 'react';
import { isShop, shopHost, shopIdFrom, type Product } from '@/lib/catalog';
import { ProductPhotos } from './product-photos';

export function Catalog({label,persona,category,products,save,generate,admin=false,privateMode=true}: {
  label:string;persona:string;category:string;products:Product[];admin?:boolean;privateMode?:boolean;
  save:(product:Product)=>Promise<boolean>;generate:(trendingId?:string)=>void;
}) {
  const [editing,setEditing]=useState<Product>();
  const [showEditor,setShowEditor]=useState(false);
  const [trend,setTrend]=useState('');
  const [error,setError]=useState('');
  const [saved,setSaved]=useState('');
  const shop=isShop(persona);
  const total=products.reduce((sum,item)=>sum+item.weight,0);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    const data=new FormData(form);
    const field=(name:string)=>String(data.get(name)??'').trim();
    const name=field('name'),knowledge=field('knowledge'),weight=Number(field('weight'));
    // A product link pasted into the ID field (e.g. the app's vt.tokopedia.com share link, which holds no ID) is kept
    // as the product's URL instead of being refused; without an ID the product is found by its name in the showcase.
    const typedId=field('shopId'),typedLink=/^https:\/\//i.test(typedId)?typedId:'';
    const target=field('target')||(shop&&typedLink&&!shopIdFrom(typedLink)?typedLink:'');
    const shopId=shopIdFrom(typedId)||shopIdFrom(target);
    try {
      if(!name || !knowledge || !Number.isInteger(weight) || weight<0 || weight>100) throw Error('Isi nama, pengetahuan produk, dan bobot 0–100.');
      if(target) {
        const url=new URL(target);
        if(url.protocol!=='https:' || url.username || url.password) throw Error('Gunakan URL HTTPS.');
        if(shop && !shopHost(url.hostname)) throw Error('Gunakan URL produk TikTok Shop atau Tokopedia.');
      }
      if(shop && typedId && !typedLink && !shopId) throw Error('ID produk TikTok Shop berupa angka panjang (biasanya diawali 17…). Kosongkan saja bila belum tahu: produk dicari dengan namanya di etalase.');
    } catch(cause) {
      return setError(cause instanceof Error ? cause.message : 'Periksa kembali data katalog.');
    }
    const product={id:editing?.id??crypto.randomUUID(),persona,category,name,knowledge,target,shopId,weight};
    if(await save(product)) {
      setError('');
      // A new product stays open so its photos can be added right away.
      if(!editing&&privateMode){setEditing(product);setSaved('Produk tersimpan. Tambahkan fotonya di bawah.');}
      else {form.reset();setEditing(undefined);setShowEditor(false);setSaved('');}
    }
  }
  return <>
    {!showEditor&&!editing&&<section className="work-card add-product-card"><div><h2>Produk</h2><p>Tambahkan produk agar Asiko bisa membuat konten yang spesifik.</p></div><button type="button" className="btn btn-dark" onClick={()=>setShowEditor(true)}>Tambah produk</button></section>}
    {(showEditor||!!editing)&&<form key={editing?.id??'new'} className="work-card form-grid" onSubmit={submit}>
      <div className="full form-intro"><h2>{editing?'Edit produk':'Tambah produk'}</h2><p>Isi nama dan jelaskan produk atau layanan. Asiko memakai informasi ini untuk caption dan video.</p></div>
      <label>Nama produk<input name="name" defaultValue={editing?.name} maxLength={100} required placeholder="Contoh: Sewa Playbox PS3"/></label>
      <label className="full">Deskripsi produk<textarea name="knowledge" defaultValue={editing?.knowledge} maxLength={1500} required placeholder="Apa yang didapat, manfaat, lokasi, dan cara pesan?"/></label>
      <details className="full"><summary>Pengaturan lanjutan</summary><div className="form-grid"><label>Prioritas rotasi<input name="weight" type="number" min={0} max={100} defaultValue={editing?.weight??1} required/><span className="compact-help">0 = jeda produk ini.</span></label>{shop&&<label>ID produk TikTok Shop (boleh kosong)<input name="shopId" defaultValue={editing?.shopId} maxLength={300} placeholder="1729… atau tempel link produk"/><span className="compact-help">Kosong: saat posting, produk dicari dengan namanya di etalase. ID ada di Seller Center → Produk → Kelola produk, atau di link shop.tiktok.com/…/product/1729….</span></label>}<label>{shop?'URL produk TikTok Shop':'URL tujuan CTA'}<input name="target" type="url" defaultValue={editing?.target} maxLength={500}/></label></div></details>
      {error&&<p className="full work-notice" role="status">{error}</p>}
      {saved&&<p className="full work-notice" role="status">{saved}</p>}
      {editing&&privateMode&&<ProductPhotos productId={editing.id} productName={editing.name}/>}
      <div className="btn-row full"><button className="btn btn-dark">Simpan produk</button>
      {editing&&<button type="button" className="btn btn-outline" onClick={()=>{setEditing(undefined);setShowEditor(false);setError('');setSaved('')}}>Selesai</button>}</div>
    </form>}
    <section className="work-card">
      <div className="section-title-row"><div><h2>Produk tersimpan</h2><p>{products.length ? `${products.length} produk siap dipakai.` : 'Belum ada produk.'}</p></div></div>
      {products.length===0&&<p>Belum ada entri untuk persona ini.</p>}
      <ul className="draft-list">{products.map(item=><li key={item.id}><button onClick={()=>{setEditing(item);setShowEditor(true);setError('');setSaved('');scrollTo({top:0,behavior:'smooth'})}}><span><strong>{item.name}</strong><small>{item.knowledge}</small></span><span>{total?new Intl.NumberFormat('id-ID',{style:'percent',maximumFractionDigits:1}).format(item.weight/total):'0%'} · Edit</span></button></li>)}</ul>
    </section>
    {admin&&<details className="work-card"><summary>Simulasi otomasi (admin)</summary><div className="form-grid"><p className="full compact-help">Fitur simulasi untuk pengujian, bukan jalur produksi utama.</p><label>Produk tren<select value={trend} onChange={event=>setTrend(event.target.value)}><option value="">Rotasi produk</option>{products.filter(item=>item.weight>0).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label><button disabled={!total} className="btn btn-outline" onClick={()=>generate(trend||undefined)}>Jalankan simulasi</button></div></details>}
  </>;
}
