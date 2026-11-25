'use client';
import { useState, type FormEvent } from 'react';
import { isShop, type Product } from '@/lib/catalog';

export function Catalog({label,persona,category,products,save,generate}: {
  label:string;persona:string;category:string;products:Product[];
  save:(product:Product)=>Promise<boolean>;generate:(trendingId?:string)=>void;
}) {
  const [editing,setEditing]=useState<Product>();
  const [trend,setTrend]=useState('');
  const [error,setError]=useState('');
  const shop=isShop(persona);
  const total=products.reduce((sum,item)=>sum+item.weight,0);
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
      form.reset();setEditing(undefined);setError('');
    }
  }
  return <>
    <form key={editing?.id??'new'} className="work-card form-grid" onSubmit={submit}>
      <h2 className="full">{editing?'Edit entri katalog':'Tambah entri katalog'}</h2>
      <label>Nama<input name="name" defaultValue={editing?.name} maxLength={100} required/></label>
      <label>Bobot rotasi<input name="weight" type="number" min={0} max={100} defaultValue={editing?.weight??1} required/></label>
      <label className="full">Pengetahuan produk atau layanan<textarea name="knowledge" defaultValue={editing?.knowledge} maxLength={1500} required/></label>
      {shop&&<label>ID produk TikTok Shop<input name="shopId" inputMode="numeric" defaultValue={editing?.shopId} maxLength={40}/></label>}
      <label>{shop?'URL produk TikTok Shop':'URL tujuan CTA'}<input name="target" type="url" defaultValue={editing?.target} maxLength={500}/></label>
      {error&&<p className="full work-notice" role="status">{error}</p>}
      <button className="btn btn-dark">Simpan entri</button>
      {editing&&<button type="button" className="btn btn-outline" onClick={()=>{setEditing(undefined);setError('')}}>Batal</button>}
    </form>
    <section className="work-card">
      <h2>Katalog {label.toLowerCase()}</h2>
      <p>Bobot menentukan porsi konten otomatis. Gunakan bobot 0 untuk menjeda sebuah entri.</p>
      {products.length===0&&<p>Belum ada entri untuk persona ini.</p>}
      <ul className="draft-list">{products.map(item=><li key={item.id}><button onClick={()=>{setEditing(item);setError('')}}><span><strong>{item.name}</strong><small>{item.knowledge}</small></span><span>{total?new Intl.NumberFormat('id-ID',{style:'percent',maximumFractionDigits:1}).format(item.weight/total):'0%'} · Edit</span></button></li>)}</ul>
    </section>
    <section className="work-card form-grid">
      <h2 className="full">Produksi otomatis demo</h2>
      <p className="full">Agent memilih entri, membuat storyboard dan caption, lalu mengisi slot jadwal WIB. Pilihan tren di bawah memakai data simulasi.</p>
      <label>Produk tren demo<select value={trend} onChange={event=>setTrend(event.target.value)}><option value="">Gunakan rotasi katalog</option>{products.filter(item=>item.weight>0).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <button disabled={!total} className="btn btn-dark" onClick={()=>generate(trend||undefined)}>Jalankan agent</button>
    </section>
  </>;
}
