import Link from 'next/link';
import {ArrowUpRight, Check} from 'lucide-react';
import {plans,rupiah} from '@/lib/plans';
export function Pricing({compact=false,azkaMode=false}:{compact?:boolean;azkaMode?:boolean}) {
  return <div className={`pricing-grid ${compact?'pricing-compact':''}`}>{plans.map((p,index)=><article className={`price-card reveal ${p.id==='PRO'?'price-featured':''}`} style={{['--d' as string]:index}} key={p.id}>
    {p.id==='PRO'&&<span className="price-ribbon">Paling pas untuk bertumbuh</span>}
    <span className="plan-name">{p.name}</span>
    <p className="plan-desc">{p.description}</p>
    <div className="plan-price">{rupiah(p.price)}<span>/bulan</span></div>
    <Link className={`btn ${p.id==='PRO'?'btn-primary':'btn-outline'}`} href={p.id==='FREE'?'/register':`/checkout?plan=${p.id}`}>{p.id==='FREE'?'Mulai gratis':`Pilih ${p.name}`}<ArrowUpRight size={17}/></Link>
    <ul>{p.features.map(f=><li key={f}><Check size={15}/>{azkaMode && /Flow/.test(f) ? 'Render video otomatis (azka)' : f}</li>)}</ul>
    <div className="plan-storage">{p.storage} penyimpanan · Analitik {p.analytics}</div>
  </article>)}</div>;
}
