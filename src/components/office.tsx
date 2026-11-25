'use client';
import { useEffect,useRef,useState } from 'react';
import * as T from 'three';

type Job = {id:string;title:string;created:number;scheduledAt:string;trend?:boolean};
const time = new Intl.DateTimeFormat('id-ID',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Jakarta'});
const colors={idle:0x82926c,active:0xd9f577,blocked:0xe39a71};
type Status = keyof typeof colors;
const stages=['CEO Agent','Viral Trend Agent','Concept Agent','Script Agent','Visual Prompt Agent','Scheduler Agent'];
const stageTime=(job:Job,agent:string)=>stages.includes(agent)?job.created+stages.indexOf(agent)*2200:Date.parse(job.scheduledAt);

export function Office({agents,jobs}:{agents:string[];jobs:Job[]}) {
  const [selected,setSelected]=useState(0);
  const [now,setNow]=useState(()=>Date.now());
  const [fallback,setFallback]=useState(false);
  const mount=useRef<HTMLDivElement>(null);
  const updateScene=useRef<(statuses:Status[],selected:number)=>void>(undefined);
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[]);
  const statuses:Status[]=agents.map(agent=>{
    if(!stages.includes(agent)) return 'blocked';
    if(jobs.some(job=>stageTime(job,agent)<=now && now<stageTime(job,agent)+2200)) return 'active';
    return 'idle';
  });
  useEffect(()=>{
    const host=mount.current;
    if(!host) return;
    let renderer:T.WebGLRenderer;
    try {renderer=new T.WebGLRenderer({antialias:true});} catch {setFallback(true);return;}
    renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));
    host.append(renderer.domElement);
    renderer.domElement.setAttribute('aria-hidden','true');
    const scene=new T.Scene();
    scene.background=new T.Color(0xe8ecd9);
    const camera=new T.PerspectiveCamera(39,1,.1,120);
    camera.position.set(13,16,18);camera.lookAt(0,0,0);
    scene.add(new T.HemisphereLight(0xffffff,0x635741,2.4));
    const light=new T.DirectionalLight(0xffffff,2);
    light.position.set(5,12,5);scene.add(light);
    const mesh=(size:[number,number,number],color:number,x:number,y:number,z:number)=>{
      const object=new T.Mesh(new T.BoxGeometry(...size),new T.MeshStandardMaterial({color}));
      object.position.set(x,y,z);scene.add(object);return object;
    };
    mesh([13,.35,9],0xbac29f,0,-.22,0);
    mesh([13,2,.25],0xe4dec5,0,.9,-4.5);
    mesh([.25,2,9],0xd1d6bb,-6.5,.9,0);
    mesh([4,.08,2.5],0x647b59,3.8,.03,2.8);
    const stations=Array.from({length:agents.length},(_,index)=>{
      const x=(index%5-2)*2.4,z=Math.floor(index/5)*3-2.6;
      mesh([1.55,.15,.95],0xa5744e,x,.68,z);
      mesh([.2,.65,.65],0x654b36,x-.52,.34,z);
      mesh([.2,.65,.65],0x654b36,x+.52,.34,z);
      mesh([.68,.42,.12],0x303e32,x,1,z-.22);
      const body=mesh([.45,.65,.37],colors.idle,x,.35,z+.88);
      const head=mesh([.37,.37,.37],0xf5cb9d,x,.86,z+.88);
      const marker=mesh([.68,.045,.68],0xd9f577,x,.03,z+.88);
      return {body,head,marker,x,z};
    });
    const render=()=>renderer.render(scene,camera);
    updateScene.current=(states,index)=>{
      stations.forEach(({body,head,marker,x,z},i)=>{
        const state=states[i];
        body.material.color.setHex(colors[state]);
        body.position.x=head.position.x=state==='idle'?x+.35:x;
        body.position.z=head.position.z=(state==='active'?z+.65:z+.94);
        marker.position.x=body.position.x;marker.visible=i===index;
      });
      render();
    };
    const resize=new ResizeObserver(()=>{
      if(!host.clientWidth||!host.clientHeight) return;
      camera.aspect=host.clientWidth/host.clientHeight;
      camera.zoom=host.clientWidth<500?.66:1;
      camera.updateProjectionMatrix();renderer.setSize(host.clientWidth,host.clientHeight);render();
    });
    resize.observe(host);
    return ()=>{
      resize.disconnect();updateScene.current=undefined;
      scene.traverse(item=>{if(item instanceof T.Mesh){item.geometry.dispose();item.material.dispose();}});
      renderer.dispose();renderer.domElement.remove();
    };
  },[agents.length]);
  useEffect(()=>{updateScene.current?.(statuses,selected);});
  const agent=agents[selected];
  return <section className="work-card">
    <h2>Virtual Office</h2>
    <p>Simulasi lokal · {statuses.filter(state=>state==='active').length} agent aktif</p>
    {fallback?<p role="status">Tampilan 3D memerlukan WebGL. Pilih agent dari daftar untuk melihat tugas.</p>:<div className="office-scene" ref={mount}/>}
    <div className="office-roster" aria-label="Pilih agent">{agents.map((name,index)=><button key={name} className="btn btn-outline" aria-pressed={index===selected} onClick={()=>setSelected(index)}>{name} · {({idle:'Siaga',active:'Bekerja',blocked:'Perlu integrasi'})[statuses[index]]}</button>)}</div>
    <h3>Jadwal tugas · {agent}</h3>
    <ul>{jobs.map(job=>{
      const blocked=statuses[selected]==='blocked';
      const at=stageTime(job,agent);
      return <li key={job.id}>{time.format(at)} WIB · {job.title}{agent==='Viral Trend Agent'?(job.trend?' · Tren demo':' · Rotasi katalog'):''} · {blocked?'Menunggu integrasi':now<at?'Terjadwal':now<at+2200?'Berjalan':'Selesai dalam simulasi'}</li>;
    })}</ul>
    {!jobs.length&&<p>Jalankan produksi otomatis dari katalog untuk mengisi jadwal agent.</p>}
  </section>;
}
