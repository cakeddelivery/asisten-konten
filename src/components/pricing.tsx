'use client';
import Link from 'next/link';
import {ArrowUpRight, Check} from 'lucide-react';
import {plans,rupiah} from '@/lib/plans';
export function Pricing({compact=false}:{compact?:boolean}) {return <div className={`pricing-grid ${compact?'pricing-compact':''}`}>{plans.map(p=><article className={`price-card ${p.id==='PRO'?'price-featured':''}`} key={p.id}>{p.id==='PRO'&&<span className="price-ribbon"><span>✦</span> Siap untuk bertumbuh</span>}<span className="plan-name">{p.name}</span><p className="plan-desc">{p.description}</p><div className="plan-price">{rupiah(p.price)}<span>/bulan</span></div><Link className={`btn ${p.id==='PRO'?'btn-lime':'btn-outline'}`} href={p.id==='FREE'?'/register':`/checkout?plan=${p.id}`}>{p.id==='FREE'?'Mulai gratis':`Pilih ${p.name}`}<ArrowUpRight size={17}/></Link><ul>{p.features.map(f=><li key={f}><Check size={15}/>{f}</li>)}</ul><div className="plan-storage">{p.storage} penyimpanan · Analitik {p.analytics}</div></article>)}</div>}
