'use client';
import {useEffect,useState,type FormEvent} from 'react';

const endpoint='/api/integrations/tiktok/schedule';
type Status={username?:string;allowPrivate:boolean;maxDuration?:number;browser?:boolean;jobs:{id:string;due:number;state:string;account?:string;publish_id?:string;has_media?:number;error_code?:string;log_id?:string}[]};
const labels:Record<string,string>={scheduled:'Terjadwal',sending:'Mengirim',posting:'Diposting lewat Chrome',processing:'Diproses TikTok',review:'Perlu diperiksa',PUBLISH_COMPLETE:'Terbit privat',FAILED:'Gagal di TikTok'};
export function TikTokSchedule(){
  const [info,setInfo]=useState<Status>();
  const [file,setFile]=useState<File>();
  const [preview,setPreview]=useState<{url:string;file:File}>();
  const [duration,setDuration]=useState(0);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [job,setJob]=useState('');
  const [consent,setConsent]=useState(false);
  useEffect(()=>{
    if(!file)return;
    const url=URL.createObjectURL(file);
    setPreview({url,file});
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  useEffect(()=>{
    const controller=new AbortController();
    const load=async()=>{try{const r=await fetch(endpoint,{signal:controller.signal});if(r.ok)setInfo(await r.json());}catch{}};
    void load();
    const interval=setInterval(load,15000);
    return ()=>{controller.abort();clearInterval(interval);};
  },[]);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!file||!info?.username||!consent||!duration||busy)return;
    const form=event.currentTarget;
    const fields=new FormData(form);
    const due=Date.parse(String(fields.get('when'))+':00+07:00');
    if(!Number.isFinite(due)||due<=Date.now())return setNotice('Pilih waktu WIB di masa depan.');
    const id=job||crypto.randomUUID();setJob(id);setBusy(true);
    try{
      const response=await fetch(endpoint,{method:'POST',headers:{
        'content-type':'video/mp4','x-asko-job':id,'x-asko-creator':info.username,
        'x-asko-due':String(due),'x-asko-duration':String(duration),
        'x-asko-caption':encodeURIComponent(String(fields.get('caption'))),'x-asko-draft':String(fields.get('draft')??''),'x-asko-consent':'SELF_ONLY',
      },body:file});
      if(!response.ok)throw new Error();
      setNotice('Jadwal privat tersimpan. Worker akan mengirim video saat waktunya tiba.');
      setJob('');setConsent(false);setFile(undefined);setDuration(0);form.reset();
    }catch{setNotice('Jadwal belum dikonfirmasi. Coba kirim ulang tanpa mengubah pilihan.');}
    finally{setBusy(false);}
  }
  if(!info)return null;
  return <section className="work-card"><h3>Posting TikTok</h3>
    {info.allowPrivate&&info.username?<form className="form-grid" onSubmit={submit} onChange={()=>setConsent(false)}>
      <p className="full">Akun @{info.username} · {info.browser?'posting privat (Hanya saya) lewat Chrome connector: cara cepat mengetes posting':'posting privat (Sandbox)'}</p>
      <label>MP4 final<input type="file" accept="video/mp4" required disabled={busy} onChange={e=>{setFile(e.target.files?.[0]);setDuration(0);}}/></label>
      <label>Waktu tayang WIB<input name="when" type="datetime-local" required disabled={busy}/></label>
      {preview?.file===file&&preview&&<video className="full" controls src={preview.url} style={{maxHeight:300}}
        onLoadedMetadata={event=>setDuration(event.currentTarget.duration)}/>}
      <label className="full">Brief posting<textarea name="caption" maxLength={2200} required disabled={busy}/></label>
      <label className="full" style={{display:'flex',alignItems:'flex-start',gap:10}}>
        <input type="checkbox" style={{width:'auto',minHeight:0,flex:'none',marginTop:3}} checked={consent} disabled={busy} onChange={e=>{e.stopPropagation();setConsent(e.target.checked);}}/>
        <span>Setuju kirim video dan caption ini ke TikTok pada waktu pilihan (privat).</span>
      </label>
      <button className="btn btn-dark" disabled={busy||!consent||!duration||duration>(info.maxDuration??0)}>Jadwalkan privat</button>
    </form>:<p>Posting privat belum tersedia untuk akun ini.</p>}
    {notice&&<p role="status">{notice}</p>}
    {info.jobs.length>0&&<details><summary>Riwayat · {info.jobs.length}</summary><ul>{info.jobs.map(item=><li key={item.id}>
      <p>{new Date(item.due).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})} WIB · {item.state==='PUBLISH_COMPLETE'&&item.account?.startsWith('browser:')?'Terbit lewat Chrome':labels[item.state]??item.state}</p>
      {item.error_code && <p><code>{item.error_code}</code>{item.log_id && <> · Log <code>{item.log_id}</code></>}</p>}
      {item.has_media ? <video controls playsInline preload="metadata" aria-label="Pratinjau video terjadwal"
        style={{width:'100%',maxWidth:260,maxHeight:300,objectFit:'contain'}} src={endpoint+'?preview='+encodeURIComponent(item.id)}/>
        : <small>Pratinjau MP4 sudah tidak tersedia.</small>}
    </li>)}</ul></details>}
  </section>;
}
