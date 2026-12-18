'use client';
import { useState, type FormEvent } from 'react';
import { isShop, rotationShares, shopHost, shopIdFrom, type Product } from '@/lib/catalog';
import { Modal } from './ui';
import { ProductPhotos } from './product-photos';
import { LinkPhotos, ProductLink, linkSummary, type LinkFound } from './product-link';
import { isKuliner, parsePrice, rupiah, type Food } from '@/lib/food';

export function Catalog({label,persona,category,products,save,privateMode=true}: {
  label:string;persona:string;category:string;products:Product[];privateMode?:boolean;
  save:(product:Product)=>Promise<boolean>;
}) {
  const [editing,setEditing]=useState<Product>();
  const [showEditor,setShowEditor]=useState(false);
  const [error,setError]=useState('');
  const [saved,setSaved]=useState('');
  // What "Ambil info" read from a product link: it fills the new product's fields; its chosen photos are added on save.
  const [found,setFound]=useState<LinkFound>();
  const [chosen,setChosen]=useState<number[]>([]);
  const [photosKey,setPhotosKey]=useState(0);
  // Draft rotation weight of the product in the popup: changing it recomputes
  // every product's percentage live (total always 100%, 0 = paused).
  const [weight,setWeight]=useState(1);
  const shop=isShop(persona);
  const kuliner=isKuliner(persona,category);
  const shares=rotationShares(products.map(item=>item.weight));
  const percent=(value:number)=>`${value.toLocaleString('id-ID',{minimumFractionDigits:1,maximumFractionDigits:1})}%`;
  // Live preview inside the popup: the edited product counts with its draft
  // weight, a new product joins the list, so all shares move together.
  const previewItems=editing
    ? products.map(item=>({id:item.id,name:item.name,weight:item.id===editing.id?weight:item.weight,current:item.id===editing.id}))
    : [...products.map(item=>({id:item.id,name:item.name,weight:item.weight,current:false})),{id:'__new__',name:'Produk ini (baru)',weight,current:true}];
  const previewShares=rotationShares(previewItems.map(item=>item.weight));
  const previewTotal=previewShares.reduce((sum,value)=>sum+value,0);
  function openEditor(item?:Product){setEditing(item);setWeight(item?.weight??1);setShowEditor(true);setError('');setSaved('');if(!item){setFound(undefined);setChosen([]);}}
  function closeEditor(){setEditing(undefined);setShowEditor(false);setError('');setSaved('');setFound(undefined);setChosen([]);}
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    const data=new FormData(form);
    const field=(name:string)=>String(data.get(name)??'').trim();
    const name=field('name'),knowledge=field('knowledge');
    // A product link pasted into the ID field (e.g. the app's vt.tokopedia.com share link, which holds no ID) is kept
    // as the product's URL instead of being refused; without an ID the product is found by its name in the showcase.
    const typedId=field('shopId'),typedLink=/^https:\/\//i.test(typedId)?typedId:'';
    const target=field('target')||(shop&&typedLink&&!shopIdFrom(typedLink)?typedLink:'');
    let shopId=shopIdFrom(typedId)||shopIdFrom(target);
    // A share link (vt.tokopedia.com/t/…) holds no ID: the server opens it and reads the product's ID, and the owner
    // sees which product was found. Without it the yellow cart falls back to a search by name.
    let note='';
    const link=typedLink||target;
    // (A link just read with "Ambil info" was already looked up there.)
    if(shop&&!shopId&&link&&privateMode&&!(found&&link===found.url)) {
      setError('');setSaved('Membaca ID produk dari tautan…');
      const answer=await fetch('/api/catalog/shop-id',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({link})})
        .then(async response=>response.ok?await response.json() as {id:string;title?:string}:undefined).catch(()=>undefined);
      if(answer?.id){shopId=answer.id;note=`ID produk ${answer.id} ditemukan dari tautan${answer.title?` (“${answer.title}”)`:''}. Pastikan itu produk yang benar.`;}
      else note='ID produk tidak bisa dibaca dari tautan ini. Tautan tetap tersimpan; saat posting produk dicari dengan namanya. Agar keranjang kuning pasti benar, isi ID dari Seller Center → Produk (angka 17…).';
      setSaved('');
    }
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
    // Review kuliner: price, outlet and location make the 9-shot review; without them the usual video is made.
    let food:Food|undefined;
    try {
      if(kuliner) {
        const priceText=field('price'),outlet=field('outlet'),location=field('location'),highlight=field('highlight'),order=field('order');
        if(priceText||outlet||location||highlight||order) {
          const price=parsePrice(priceText);
          if(!price) throw Error('Isi harga dalam rupiah, misalnya 15000 atau 15rb.');
          if(!outlet||!location) throw Error('Isi nama outlet dan lokasinya untuk video review kuliner.');
          food={price,outlet,location,...(highlight?{highlight}:{}),...(order?{order}:{})};
        }
      }
    } catch(cause) {
      return setError(cause instanceof Error ? cause.message : 'Periksa kembali data katalog.');
    }
    const kf=(key:string)=>field(key)||undefined;
    const knowledgeFields={priceText:kf('priceText'),benefits:kf('benefits'),audience:kf('audience'),advantages:kf('advantages'),variants:kf('variants'),stockNote:kf('stockNote'),serviceArea:kf('serviceArea'),serviceHours:kf('serviceHours')};
    const product={id:editing?.id??crypto.randomUUID(),persona,category,name,knowledge,target,shopId,weight,...(food?{food}:{}),
      ...(Object.values(knowledgeFields).some(Boolean)?{knowledgeFields}:{})};
    if(await save(product)) {
      setError('');
      // The photos chosen from the product link are added to the product just saved.
      if(found&&!editing&&chosen.length) {
        setSaved('Menyimpan foto dari link…');
        const added=await fetch('/api/catalog/grab',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({grab:found.grab,product:product.id,photos:chosen})})
          .then(async response=>response.ok?await response.json() as {added:number}:undefined).catch(()=>undefined);
        note=(note?note+' ':'')+(added?.added?`${added.added} foto dari link ditambahkan.`:'Foto dari link belum tersimpan (hasil bacaan kedaluwarsa); tambahkan fotonya di bawah.');
        setPhotosKey(key=>key+1);
      }
      if(found){setFound(undefined);setChosen([]);}
      // A new product stays open so its photos can be added right away; one whose ID was looked up stays open too,
      // so the owner reads what was found.
      if(!editing&&privateMode){setEditing(product);setWeight(product.weight);setSaved((note?note+' ':'')+'Produk tersimpan.'+(note.includes('ditambahkan')?' Foto lain bisa ditambahkan di bawah.':' Tambahkan fotonya di bawah.'));}
      else if(note){setEditing(product);setWeight(product.weight);setSaved(note+' Produk tersimpan.');}
      else {form.reset();closeEditor();}
    }
  }
  return <>
    <section className="work-card add-product-card"><div><h2>Produk</h2><p>Tambahkan produk agar Asiko bisa membuat konten yang spesifik.</p></div><button type="button" className="btn btn-dark" onClick={()=>openEditor()}>Tambah produk</button></section>
    {(showEditor||!!editing)&&<Modal title={editing?'Edit produk':'Tambah produk'} wide onClose={closeEditor}><form key={editing?.id??(found?'link-'+found.grab:'new')} className="form-grid" onSubmit={submit}>
      <div className="full form-intro"><p>Isi nama dan jelaskan produk atau layanan. Asiko memakai informasi ini untuk caption dan video.</p></div>
      {!editing&&shop&&privateMode&&<ProductLink onFound={next=>{setFound(next);setChosen(Array.from({length:next.photos},(_,index)=>index));setError('');setSaved(linkSummary(next));}}/>}
      <label>Nama produk<input name="name" defaultValue={editing?.name??found?.name} maxLength={100} required placeholder="Contoh: Sewa Playbox PS3"/></label>
      {kuliner&&<fieldset className="full form-grid food-fields"><legend>Review kuliner</legend>
        <p className="full compact-help">Diisi untuk video review 9 shot: hook sambil makan, sapa di outlet, pamer menu dan harganya, gigitan pertama, lalu ajakan pesan. Harga diucapkan dan tampil di teks hook. Foto produk: foto pertama = menu dari dekat, foto kedua = depan outlet/banner (keduanya disisipkan asli ke video).</p>
        <label>Harga (Rp)<input name="price" inputMode="numeric" defaultValue={editing?.food?rupiah(editing.food.price):''} maxLength={20} placeholder="15000"/></label>
        <label>Nama outlet<input name="outlet" defaultValue={editing?.food?.outlet} maxLength={60} placeholder="Warung Mbah Mijan"/></label>
        <label>Lokasi outlet<input name="location" defaultValue={editing?.food?.location} maxLength={60} placeholder="Desa Balun, Lamongan"/></label>
        <label>Keunggulan / keunikan<input name="highlight" defaultValue={editing?.food?.highlight} maxLength={80} placeholder="Kuliner unik hanya ada di Desa Balun"/></label>
        <label className="full">Ajakan pesan (diucapkan di akhir dan jadi banner)<input name="order" defaultValue={editing?.food?.order} maxLength={100} placeholder="Pesen lewat Cak Ed Delivery, tak terno sampe omah!"/><span className="compact-help">Banner diambil dari kalimat sebelum koma, misalnya “PESEN LEWAT CAK ED DELIVERY”. Kosong: ajakan mampir ke outlet.</span></label>
      </fieldset>}
      <label className="full">Deskripsi produk<textarea name="knowledge" defaultValue={editing?.knowledge??found?.description} maxLength={1500} required placeholder="Apa yang didapat, manfaat, lokasi, dan cara pesan?"/></label>
      <details className="full"><summary>Product Knowledge terstruktur (opsional, makin lengkap makin tepat)</summary><div className="form-grid">
        <label>Harga<input name="priceText" defaultValue={editing?.knowledgeFields?.priceText} maxLength={80} placeholder="Rp79.000"/></label>
        <label>Manfaat utama<input name="benefits" defaultValue={editing?.knowledgeFields?.benefits} maxLength={300} placeholder="Adem, tidak menerawang"/></label>
        <label>Target pembeli<input name="audience" defaultValue={editing?.knowledgeFields?.audience} maxLength={200} placeholder="Ibu muda, hijabers"/></label>
        <label>Keunggulan<input name="advantages" defaultValue={editing?.knowledgeFields?.advantages} maxLength={300} placeholder="Rayon premium, busui friendly"/></label>
        <label>Varian<input name="variants" defaultValue={editing?.knowledgeFields?.variants} maxLength={200} placeholder="Hitam, krem, sage"/></label>
        <label>Stok<input name="stockNote" defaultValue={editing?.knowledgeFields?.stockNote} maxLength={120} placeholder="Ready, kirim hari ini"/></label>
        <label>Area layanan (jasa)<input name="serviceArea" defaultValue={editing?.knowledgeFields?.serviceArea} maxLength={120} placeholder="Lamongan & sekitarnya"/></label>
        <label>Jam operasional (jasa)<input name="serviceHours" defaultValue={editing?.knowledgeFields?.serviceHours} maxLength={80} placeholder="07.00–22.00 WIB"/></label>
      </div></details>
{shop&&<label>ID produk TikTok Shop (boleh kosong)<input name="shopId" defaultValue={editing?.shopId??found?.shopId} maxLength={300} placeholder="1729… atau tempel link produk"/><span className="compact-help">Isi agar keranjang kuning tepat. Boleh tempel link produk; kosong berarti dicari lewat nama.</span></label>}
      <fieldset className="full form-grid rotation-fields"><legend>Prioritas rotasi</legend>
        <label>Angka prioritas<input name="weight" type="number" min={0} max={100} value={weight} required onChange={event=>setWeight(Math.min(100,Math.max(0,Math.trunc(Number(event.target.value)||0))))}/><span className="compact-help">Makin besar angka, makin sering produk ini tampil. 0 = jeda produk ini.</span></label>
        <label>Geser prioritas<input type="range" min={0} max={100} step={1} value={weight} aria-label="Geser prioritas rotasi" onChange={event=>setWeight(Number(event.target.value))}/><span className="compact-help">Produk ini: <strong>{weight===0?'jeda (0%)':percent(previewShares[previewItems.findIndex(item=>item.current)]??0)}</strong> dari rotasi.</span></label>
        <div className="full rotation-preview" aria-live="polite">
          <p className="compact-help">Porsi rotasi semua produk (berubah langsung saat angka digeser):</p>
          <ul>{previewItems.map((item,index)=><li key={item.id} data-current={item.current||undefined}><span>{item.name}{item.current?' · produk ini':''}</span><span>{item.weight===0?'jeda · 0,0%':`angka ${item.weight} · ${percent(previewShares[index])}`}</span></li>)}</ul>
          <p className="compact-help"><strong>Total {percent(Math.round(previewTotal*10)/10)}</strong>{previewTotal===0?' — semua produk dijeda, tidak ada yang dirotasi.':''}</p>
        </div>
      </fieldset>
      <details className="full"><summary>Pengaturan lanjutan</summary><div className="form-grid"><label>{shop?'URL produk TikTok Shop':'URL tujuan CTA'}<input name="target" type="url" defaultValue={editing?.target??(found&&shop?found.url:undefined)} maxLength={500}/></label></div></details>
      {error&&<p className="full work-notice" role="status">{error}</p>}
      {saved&&<p className="full work-notice" role="status">{saved}</p>}
      {!editing&&found&&<LinkPhotos found={found} chosen={chosen} setChosen={setChosen}/>}
      {editing&&privateMode&&<ProductPhotos key={photosKey} productId={editing.id} productName={editing.name}/>}
      <div className="btn-row full"><button className="btn btn-dark">Simpan produk</button>
      <button type="button" className="btn btn-outline" onClick={closeEditor}>{editing?'Selesai':'Batal'}</button></div>
    </form></Modal>}
    <section className="work-card">
      <div className="section-title-row"><div><h2>Produk tersimpan</h2><p>{products.length ? `${products.length} produk siap dipakai.` : 'Belum ada produk.'}</p></div></div>
      {products.length===0&&<p>Belum ada entri untuk persona ini.</p>}
      <ul className="draft-list">{products.map((item,index)=><li key={item.id}><button onClick={()=>openEditor(item)}><span><strong>{item.name}{item.food&&<> · {rupiah(item.food.price)}</>}</strong><small>{item.food?`${item.food.outlet}, ${item.food.location} · `:''}{item.knowledge}</small></span><span>{item.weight===0?'jeda · 0,0%':`angka ${item.weight} · ${percent(shares[index])}`} · Edit</span></button></li>)}</ul>
      {products.length>0&&<p className="compact-help">Total rotasi <strong>{percent(Math.round(shares.reduce((sum,value)=>sum+value,0)*10)/10)}</strong>. Klik produk untuk mengubah angka prioritasnya; persentase produk lain ikut berubah.</p>}
    </section>
  </>;
}
